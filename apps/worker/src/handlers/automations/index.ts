import type { Processor, Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AUTOMATION_JOB_OPTIONS,
  isWithinActiveHours,
  log,
  matchesAutomationConditions,
  type AutomationAction,
  type AutomationContext,
  type AutomationQueueJob,
  type AutomationTrigger,
  type AutomationTriggerJob,
  type MessageSendJob,
  type SyncQueueJob,
} from "@fabble/shared";

import { runAutomationAction } from "./actions";
import { reloadAutomationClockSchedulers } from "./clock-schedulers";
import { loadAutomationContext } from "./context";
import { runAutomationScheduleTick } from "./schedule-tick";
import { getServiceClient } from "../../supabase";
import { runFulfillmentAutomationStart, runFulfillmentAutomationSweepJob } from "../fulfillment-automation";
import { errMsg, getConnectedWhatsAppClient, getWhatsAppSummaryRecipient } from "../whatsapp/util";

interface AutomationRuleRow {
  id: string;
  trigger: AutomationTrigger;
  conditions: Record<string, unknown> | null;
  actions: AutomationAction[] | null;
  is_active: boolean;
  run_count: number;
  schedule_mode?: string | null;
  timezone?: string | null;
  quiet_hours_start?: string | null;
  quiet_hours_end?: string | null;
}

/**
 * Builds the `automations` queue processor (spec 4.9 / 6.8).
 *
 * Handles two job shapes:
 *  - A fresh trigger (`ruleId` unset): loads the entity's context, finds
 *    every active rule for `trigger` whose `conditions` match, and runs
 *    each rule's `actions` from the start.
 *  - A resumed job (`ruleId` + `actionIndex` set, enqueued by a `wait`
 *    action): re-runs a single rule's remaining actions.
 *
 * Also handles the nightly `order.no_confirmation_24h` scan
 * ({@link AUTOMATION_NO_CONFIRMATION_SCAN_JOB_NAME}).
 */
export function createProcessAutomationJob(
  automationsQueue: Queue<AutomationQueueJob>,
  messageSendQueue: Queue<MessageSendJob>,
  syncJobsQueue?: Queue<SyncQueueJob>,
): Processor<AutomationQueueJob> {
  return async (job) => {
    const data = job.data;

    if ((data as { kind?: string }).kind === "automation-no-confirmation-scan") {
      await runNoConfirmationScan(getServiceClient(), automationsQueue);
      return;
    }

    if ((data as { kind?: string }).kind === "cart-abandoned-scan") {
      await runCartAbandonedScan(getServiceClient(), automationsQueue);
      return;
    }

    if ((data as { kind?: string }).kind === "daily-summary") {
      await sendDailySummary(getServiceClient());
      return;
    }

    if ((data as { kind?: string }).kind === "fulfillment-automation-start") {
      const { orderId } = data as { orderId: string };
      await runFulfillmentAutomationStart(getServiceClient(), messageSendQueue, orderId, syncJobsQueue);
      return;
    }

    if ((data as { kind?: string }).kind === "fulfillment-automation-sweep") {
      await runFulfillmentAutomationSweepJob(getServiceClient(), messageSendQueue, syncJobsQueue);
      return;
    }

    if ((data as { kind?: string }).kind === "automation-schedule-tick") {
      await runAutomationScheduleTick(getServiceClient(), automationsQueue);
      return;
    }

    if ((data as { kind?: string }).kind === "automation-clock-reload") {
      if (!syncJobsQueue) {
        log("warn", "worker.automations", "clock reload skipped — syncJobsQueue not wired");
        return;
      }
      await reloadAutomationClockSchedulers(getServiceClient(), automationsQueue, syncJobsQueue);
      return;
    }

    await processAutomationTrigger(getServiceClient(), automationsQueue, messageSendQueue, data as AutomationTriggerJob);
  };
}

async function processAutomationTrigger(
  supabase: SupabaseClient,
  automationsQueue: Queue<AutomationQueueJob>,
  messageSendQueue: Queue<MessageSendJob>,
  job: AutomationTriggerJob,
): Promise<void> {
  const { trigger, entityId, ruleId, actionIndex, onlyRuleId } = job;

  const context = await loadAutomationContext(supabase, trigger, entityId);
  if (!context) return;

  if (ruleId && actionIndex !== undefined) {
    const { data: rule, error } = await supabase
      .from("automation_rules")
      .select(
        "id, trigger, conditions, actions, is_active, run_count, schedule_mode, timezone, quiet_hours_start, quiet_hours_end",
      )
      .eq("id", ruleId)
      .maybeSingle<AutomationRuleRow>();
    if (error) throw new Error(error.message);
    if (!rule || !rule.is_active) return;

    // A resume job's only other protection is its deterministic jobId, and
    // BullMQ stops enforcing that once `removeOnComplete` evicts the
    // completed job (24h) -- after which an identical add would replay the
    // remaining actions, re-sending anything already sent. The claim row
    // taken before the first action is still there, so requiring it to be
    // 'running' makes the resume path idempotent for the row's lifetime
    // rather than the job's.
    if (!(await claimIsRunning(supabase, rule.id, entityId))) {
      log("info", "worker.automations", "resume skipped — run already finished", {
        ruleId: rule.id,
        entityId,
        actionIndex,
      });
      return;
    }

    await runRuleActions(supabase, automationsQueue, messageSendQueue, rule, entityId, context, actionIndex);
    return;
  }

  let rulesQuery = supabase
    .from("automation_rules")
    .select(
      "id, trigger, conditions, actions, is_active, run_count, schedule_mode, timezone, quiet_hours_start, quiet_hours_end",
    )
    .eq("trigger", trigger)
    .eq("is_active", true);

  if (onlyRuleId) {
    rulesQuery = rulesQuery.eq("id", onlyRuleId);
  } else {
    // Event path: only event-mode rules. Hourly/daily rules fire via schedule-tick.
    rulesQuery = rulesQuery.eq("schedule_mode", "event");
  }

  const { data: rules, error } = await rulesQuery.returns<AutomationRuleRow[]>();
  if (error) throw new Error(error.message);
  if (!rules || rules.length === 0) return;

  // Idempotency. This was a SELECT of existing automation_runs followed by
  // an unguarded INSERT after the actions ran -- a read-then-act window with
  // no database constraint behind it, so two concurrent deliveries of the
  // same trigger both saw an empty set and both executed. For a rule whose
  // first action is `send_wa_template`, that is a duplicate WhatsApp message
  // to a real customer.
  //
  // Now the run row is INSERTed as a claim BEFORE any action executes, and
  // the unique index on (rule_id, entity_id) is what actually enforces
  // once-only execution: the loser of the race gets 23505 and stops without
  // having sent anything.
  //
  // Scheduled firings (onlyRuleId) reuse claimRun; unique (rule_id, entity_id)
  // means a rule runs at most once per entity for its lifetime — for recurring
  // hourly scans of the same stuck order we finish with detail.scheduled and
  // delete the claim on skip-outside-window only. For schedule re-fires of the
  // same entity, we allow re-run by deleting a prior terminal claim when
  // onlyRuleId is set.
  for (const rule of rules) {
    if (onlyRuleId) {
      await supabase.from("automation_runs").delete().eq("rule_id", rule.id).eq("entity_id", entityId);
    }

    if (!(await claimRun(supabase, rule.id, entityId))) continue;

    if (
      !onlyRuleId &&
      !isWithinActiveHours(
        new Date(),
        rule.quiet_hours_start,
        rule.quiet_hours_end,
        rule.timezone || "Asia/Karachi",
      )
    ) {
      await finishRun(supabase, rule.id, entityId, "skipped", { reason: "outside_active_hours" });
      continue;
    }

    if (!matchesAutomationConditions(rule.conditions, context)) {
      await finishRun(supabase, rule.id, entityId, "skipped", { reason: "conditions_not_met" });
      continue;
    }
    await runRuleActions(supabase, automationsQueue, messageSendQueue, rule, entityId, context, 0);
  }
}

/** Postgres unique-violation — the other worker claimed this (rule, entity) first. */
const UNIQUE_VIOLATION = "23505";

/**
 * Takes the execution claim for one (rule, entity) pair by inserting its
 * `automation_runs` row up front. Returns false when another delivery
 * already holds it, in which case this delivery must not run the rule's
 * actions.
 */
async function claimRun(supabase: SupabaseClient, ruleId: string, entityId: string): Promise<boolean> {
  const { error } = await supabase
    .from("automation_runs")
    .insert({ rule_id: ruleId, entity_id: entityId, status: "running", detail: {} });
  if (!error) return true;
  if (error.code === UNIQUE_VIOLATION) return false;
  throw new Error(error.message);
}

/** True while this (rule, entity)'s claim row is still `running` — i.e. the run hasn't reached a terminal status. */
async function claimIsRunning(supabase: SupabaseClient, ruleId: string, entityId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from("automation_runs")
    .select("status")
    .eq("rule_id", ruleId)
    .eq("entity_id", entityId)
    .maybeSingle<{ status: string }>();
  if (error) throw new Error(error.message);
  return data?.status === "running";
}

/** Runs `rule.actions` starting at `startIndex`. A `wait` action re-enqueues a delayed resume job and stops. */
async function runRuleActions(
  supabase: SupabaseClient,
  automationsQueue: Queue<AutomationQueueJob>,
  messageSendQueue: Queue<MessageSendJob>,
  rule: AutomationRuleRow,
  entityId: string,
  context: AutomationContext,
  startIndex: number,
): Promise<void> {
  const actions = rule.actions ?? [];

  for (let i = startIndex; i < actions.length; i++) {
    const action = actions[i]!;

    if (action.type === "wait") {
      const delayMs = Math.max(0, (action.minutes ?? 0) * 60_000);
      const resumeJob: AutomationTriggerJob = {
        trigger: rule.trigger,
        entityId,
        ruleId: rule.id,
        actionIndex: i + 1,
      };
      await automationsQueue.add(`${rule.trigger}:resume`, resumeJob, {
        ...AUTOMATION_JOB_OPTIONS,
        delay: delayMs,
        // `|`, not `:` -- see apps/web/src/lib/queue.ts's enqueueAutomationTrigger
        // for why BullMQ rejects a multi-part `:`-separated custom jobId.
        jobId: `${rule.trigger}|resume|${rule.id}|${entityId}|${i + 1}`,
      });
      return;
    }

    try {
      await runAutomationAction(supabase, messageSendQueue, action, context);
    } catch (error) {
      await finishRun(supabase, rule.id, entityId, "failed", { action, error: errMsg(error) });
      return;
    }
  }

  await finishRun(supabase, rule.id, entityId, "success", { trigger: rule.trigger });
  await supabase
    .from("automation_rules")
    .update({ run_count: rule.run_count + 1 })
    .eq("id", rule.id);
}

/**
 * Moves this (rule, entity)'s claim row from `running` to its terminal
 * status. An UPDATE rather than an INSERT: the row already exists because
 * `claimRun` created it before the actions ran, and the unique index would
 * reject a second insert for the same pair anyway.
 */
async function finishRun(
  supabase: SupabaseClient,
  ruleId: string,
  entityId: string,
  status: "success" | "failed" | "skipped",
  detail: Record<string, unknown>,
): Promise<void> {
  await supabase
    .from("automation_runs")
    .update({ status, detail })
    .eq("rule_id", ruleId)
    .eq("entity_id", entityId);
}

interface DueOrderRow {
  id: string;
}

/**
 * Candidate rows one scan pass will look at.
 *
 * Every scanner in this file used to select its candidates with no `.limit()`
 * at all, which is not the loud failure it looks like: PostgREST caps a
 * response at `max-rows` (1000 by default) and returns the truncated page
 * *without an error*. So an unbounded scan does not crash on a large backlog
 * -- it silently processes an arbitrary slice and reports success. Capping
 * explicitly makes the batching intentional and observable instead.
 *
 * Matches `SWEEP_BATCH_LIMIT` in ../fulfillment-automation/state.ts; the
 * per-rule scheduled path in ./schedule-tick.ts caps lower (100) because it
 * can fan out to WhatsApp on a misconfigured daily rule.
 */
const SCAN_BATCH_LIMIT = 500;

/**
 * Nightly-ish scan (spec 6.8 recipe 2): orders still `new`/`confirming`
 * >24h after creation fire `order.no_confirmation_24h`. Each order fires at
 * most once — active rules for this trigger should pair it with `add_tag`
 * (e.g. `no_confirmation_24h`) so a future scan can exclude already-tagged
 * orders if needed.
 */
async function runNoConfirmationScan(
  supabase: SupabaseClient,
  automationsQueue: Queue<AutomationQueueJob>,
): Promise<void> {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const { data: rules, error: rulesError } = await supabase
    .from("automation_rules")
    .select("id")
    .eq("trigger", "order.no_confirmation_24h")
    .eq("is_active", true)
    .returns<{ id: string }[]>();
  if (rulesError) throw new Error(rulesError.message);
  if (!rules || rules.length === 0) return;

  // Newest eligible first, NOT oldest.
  //
  // Firing this trigger does not change an order's status, so a processed
  // order stays in the candidate set forever -- unlike the cart scan below,
  // where `recovery_sent_at` removes the row. With `created_at ASC` the same
  // already-fired orders would fill the batch on every pass and the tail
  // would never be reached (the starvation mode documented on
  // ../fulfillment-automation/state.ts's SWEEP_BATCH_LIMIT). `DESC` puts the
  // orders that have just crossed the 24h line -- exactly the ones that have
  // never fired -- at the front, and lets long-stale ones sink.
  const { data: orders, error } = await supabase
    .from("orders")
    .select("id")
    .in("status", ["new", "confirming"])
    .lt("created_at", cutoff)
    .order("created_at", { ascending: false })
    .limit(SCAN_BATCH_LIMIT)
    .returns<DueOrderRow[]>();
  if (error) throw new Error(error.message);
  if (!orders || orders.length === 0) return;

  // Each order fires this trigger at most once, so skip any that already have
  // a run logged against an active rule for it.
  //
  // Scoped to *this batch's* ids rather than to a time window. The previous
  // shape asked for every entity_id these rules had ever touched and built a
  // JS Set from it -- a query that only grew, and that PostgREST would
  // silently truncate at 1000 rows, quietly turning the dedupe into a
  // coin-flip and re-messaging real customers. Keying on the <=500 candidate
  // ids bounds the read to the work actually in hand and makes the dedupe
  // exact, which also retires the 90-day cutoff the old version needed to
  // keep the unbounded read from growing without limit.
  const candidateIds = orders.map((o) => o.id);
  const { data: alreadyRun, error: runsError } = await supabase
    .from("automation_runs")
    .select("entity_id")
    .in(
      "rule_id",
      rules.map((r) => r.id),
    )
    .in("entity_id", candidateIds)
    .returns<{ entity_id: string }[]>();
  if (runsError) throw new Error(runsError.message);
  const alreadyRunIds = new Set((alreadyRun ?? []).map((r) => r.entity_id));

  for (const order of orders) {
    if (alreadyRunIds.has(order.id)) continue;
    const job: AutomationTriggerJob = { trigger: "order.no_confirmation_24h", entityId: order.id };
    // `|`, not `:` -- see apps/web/src/lib/queue.ts's enqueueAutomationTrigger.
    await automationsQueue.add(job.trigger, job, { ...AUTOMATION_JOB_OPTIONS, jobId: `${job.trigger}|${order.id}` });
  }
}

interface DueCheckoutRow {
  id: string;
}

/**
 * Scan (spec 5.6 #3 / 6.8 recipe 7): checkouts that are not yet completed,
 * have an email or phone, and were last updated >2h ago fire
 * `cart.abandoned` once each — `recovery_sent_at` is set immediately after
 * enqueueing so a later scan doesn't refire it.
 */
async function runCartAbandonedScan(
  supabase: SupabaseClient,
  automationsQueue: Queue<AutomationQueueJob>,
): Promise<void> {
  const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();

  // Oldest first is safe here (and fair): stamping `recovery_sent_at` below
  // drops the row out of this very filter, so each pass drains the front of
  // the queue and the next pass sees genuinely new rows. A backlog larger
  // than SCAN_BATCH_LIMIT therefore clears over consecutive passes instead of
  // being silently truncated to whatever PostgREST felt like returning.
  const { data: checkouts, error } = await supabase
    .from("checkouts")
    .select("id")
    .is("completed_at", null)
    .is("recovery_sent_at", null)
    .lte("shopify_updated_at", cutoff)
    .or("email.not.is.null,phone.not.is.null")
    .order("shopify_updated_at", { ascending: true })
    .limit(SCAN_BATCH_LIMIT)
    .returns<DueCheckoutRow[]>();
  if (error) throw new Error(error.message);

  for (const checkout of checkouts ?? []) {
    const job: AutomationTriggerJob = { trigger: "cart.abandoned", entityId: checkout.id };
    // `|`, not `:` -- see apps/web/src/lib/queue.ts's enqueueAutomationTrigger.
    await automationsQueue.add(job.trigger, job, { ...AUTOMATION_JOB_OPTIONS, jobId: `${job.trigger}|${checkout.id}` });
    await supabase.from("checkouts").update({ recovery_sent_at: new Date().toISOString() }).eq("id", checkout.id);
  }
}

/**
 * Daily job (spec 11, Phase 4): sends a WhatsApp text summary of the last
 * 24h — new orders + revenue, delivered orders, pending confirmations,
 * in-transit shipments and low-stock variants — to the number configured as
 * `summary_recipient_phone` on the connected WhatsApp integration. No-ops
 * (with a log line) if WhatsApp isn't connected or no recipient is set.
 */
async function sendDailySummary(supabase: SupabaseClient): Promise<void> {
  const recipient = await getWhatsAppSummaryRecipient(supabase);
  if (!recipient) {
    log("info", "worker.automations", "daily-summary: no recipient configured, skipping");
    return;
  }

  const client = await getConnectedWhatsAppClient(supabase);
  if (!client) {
    log("info", "worker.automations", "daily-summary: WhatsApp not connected, skipping");
    return;
  }

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const { data: newOrders, error: newOrdersError } = await supabase
    .from("orders")
    .select("total")
    .gte("created_at", since)
    .returns<{ total: number | null }[]>();
  if (newOrdersError) throw new Error(newOrdersError.message);
  const newOrderCount = newOrders?.length ?? 0;
  const newOrderRevenue = (newOrders ?? []).reduce((sum, o) => sum + Number(o.total ?? 0), 0);

  const { count: deliveredCount, error: deliveredError } = await supabase
    .from("orders")
    .select("id", { count: "exact", head: true })
    .eq("status", "delivered")
    .gte("updated_at", since);
  if (deliveredError) throw new Error(deliveredError.message);

  const { count: pendingCount, error: pendingError } = await supabase
    .from("orders")
    .select("id", { count: "exact", head: true })
    .in("status", ["new", "confirming"]);
  if (pendingError) throw new Error(pendingError.message);

  const { count: inTransitCount, error: inTransitError } = await supabase
    .from("shipments")
    .select("id", { count: "exact", head: true })
    .in("status", ["in_transit", "out_for_delivery"]);
  if (inTransitError) throw new Error(inTransitError.message);

  const { data: lowStockLevels, error: lowStockError } = await supabase
    .from("inventory_levels")
    .select("variant_id, available, reorder_point")
    .returns<{ variant_id: string; available: number; reorder_point: number }[]>();
  if (lowStockError) throw new Error(lowStockError.message);
  const lowStockVariants = new Set(
    (lowStockLevels ?? []).filter((l) => l.available <= l.reorder_point).map((l) => l.variant_id),
  );

  const message = [
    `📊 Fabble daily summary (last 24h)`,
    `New orders: ${newOrderCount} (Rs ${newOrderRevenue.toLocaleString("en-PK")})`,
    `Delivered: ${deliveredCount ?? 0}`,
    `Pending confirmation: ${pendingCount ?? 0}`,
    `In transit: ${inTransitCount ?? 0}`,
    `Low stock variants: ${lowStockVariants.size}`,
  ].join("\n");

  try {
    await client.sendText(recipient, message);
  } catch (err) {
    log("error", "worker.automations", "daily-summary: send failed", { error: errMsg(err) });
  }
}
