import type { Processor, Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AUTOMATION_JOB_OPTIONS,
  matchesAutomationConditions,
  type AutomationAction,
  type AutomationContext,
  type AutomationQueueJob,
  type AutomationTrigger,
  type AutomationTriggerJob,
  type MessageSendJob,
} from "@fabble/shared";

import { runAutomationAction } from "./actions";
import { loadAutomationContext } from "./context";
import { getServiceClient } from "../../supabase";
import { errMsg, getConnectedWhatsAppClient, getWhatsAppSummaryRecipient } from "../whatsapp/util";

interface AutomationRuleRow {
  id: string;
  trigger: AutomationTrigger;
  conditions: Record<string, unknown> | null;
  actions: AutomationAction[] | null;
  is_active: boolean;
  run_count: number;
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

    await processAutomationTrigger(getServiceClient(), automationsQueue, messageSendQueue, data as AutomationTriggerJob);
  };
}

async function processAutomationTrigger(
  supabase: SupabaseClient,
  automationsQueue: Queue<AutomationQueueJob>,
  messageSendQueue: Queue<MessageSendJob>,
  job: AutomationTriggerJob,
): Promise<void> {
  const { trigger, entityId, ruleId, actionIndex } = job;

  const context = await loadAutomationContext(supabase, trigger, entityId);
  if (!context) return;

  if (ruleId && actionIndex !== undefined) {
    const { data: rule, error } = await supabase
      .from("automation_rules")
      .select("id, trigger, conditions, actions, is_active, run_count")
      .eq("id", ruleId)
      .maybeSingle<AutomationRuleRow>();
    if (error) throw new Error(error.message);
    if (!rule || !rule.is_active) return;

    await runRuleActions(supabase, automationsQueue, messageSendQueue, rule, entityId, context, actionIndex);
    return;
  }

  const { data: rules, error } = await supabase
    .from("automation_rules")
    .select("id, trigger, conditions, actions, is_active, run_count")
    .eq("trigger", trigger)
    .eq("is_active", true)
    .returns<AutomationRuleRow[]>();
  if (error) throw new Error(error.message);
  if (!rules || rules.length === 0) return;

  // Idempotency guard against BullMQ redelivering this exact job (a stalled
  // job after a worker crash mid-execution, not a normal retry -- in-band
  // action failures are caught below and logged without rethrowing, so
  // `attempts` never actually replays a job that ran to completion). Without
  // this, a redelivered job re-runs every rule's actions from the start,
  // including `send_wa_template`, which mints a fresh message row and
  // duplicate send each time. A rule that already has ANY logged run
  // (success/failed/skipped) for this entity is treated as already handled.
  const { data: existingRuns, error: existingRunsError } = await supabase
    .from("automation_runs")
    .select("rule_id")
    .eq("entity_id", entityId)
    .in(
      "rule_id",
      rules.map((r) => r.id),
    )
    .returns<{ rule_id: string }[]>();
  if (existingRunsError) throw new Error(existingRunsError.message);
  const alreadyRanRuleIds = new Set((existingRuns ?? []).map((r) => r.rule_id));

  for (const rule of rules) {
    if (alreadyRanRuleIds.has(rule.id)) continue;
    if (!matchesAutomationConditions(rule.conditions, context)) {
      await logRun(supabase, rule.id, entityId, "skipped", { reason: "conditions_not_met" });
      continue;
    }
    await runRuleActions(supabase, automationsQueue, messageSendQueue, rule, entityId, context, 0);
  }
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
        jobId: `${rule.trigger}:resume:${rule.id}:${entityId}:${i + 1}`,
      });
      return;
    }

    try {
      await runAutomationAction(supabase, messageSendQueue, action, context);
    } catch (error) {
      await logRun(supabase, rule.id, entityId, "failed", { action, error: errMsg(error) });
      return;
    }
  }

  await logRun(supabase, rule.id, entityId, "success", { trigger: rule.trigger });
  await supabase
    .from("automation_rules")
    .update({ run_count: rule.run_count + 1 })
    .eq("id", rule.id);
}

async function logRun(
  supabase: SupabaseClient,
  ruleId: string,
  entityId: string,
  status: "success" | "failed" | "skipped",
  detail: Record<string, unknown>,
): Promise<void> {
  await supabase.from("automation_runs").insert({ rule_id: ruleId, entity_id: entityId, status, detail });
}

interface DueOrderRow {
  id: string;
}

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

  // Each order fires this trigger at most once — skip orders that already
  // have a run logged for any active rule on this trigger.
  const { data: alreadyRun, error: runsError } = await supabase
    .from("automation_runs")
    .select("entity_id")
    .in(
      "rule_id",
      rules.map((r) => r.id),
    )
    .returns<{ entity_id: string }[]>();
  if (runsError) throw new Error(runsError.message);
  const alreadyRunIds = new Set((alreadyRun ?? []).map((r) => r.entity_id));

  const { data: orders, error } = await supabase
    .from("orders")
    .select("id")
    .in("status", ["new", "confirming"])
    .lt("created_at", cutoff)
    .returns<DueOrderRow[]>();
  if (error) throw new Error(error.message);

  for (const order of orders ?? []) {
    if (alreadyRunIds.has(order.id)) continue;
    const job: AutomationTriggerJob = { trigger: "order.no_confirmation_24h", entityId: order.id };
    await automationsQueue.add(job.trigger, job, { ...AUTOMATION_JOB_OPTIONS, jobId: `${job.trigger}:${order.id}` });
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

  const { data: checkouts, error } = await supabase
    .from("checkouts")
    .select("id")
    .is("completed_at", null)
    .is("recovery_sent_at", null)
    .lte("shopify_updated_at", cutoff)
    .or("email.not.is.null,phone.not.is.null")
    .returns<DueCheckoutRow[]>();
  if (error) throw new Error(error.message);

  for (const checkout of checkouts ?? []) {
    const job: AutomationTriggerJob = { trigger: "cart.abandoned", entityId: checkout.id };
    await automationsQueue.add(job.trigger, job, { ...AUTOMATION_JOB_OPTIONS, jobId: `${job.trigger}:${checkout.id}` });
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
    console.log(JSON.stringify({ at: "worker.automations", level: "info", message: "daily-summary: no recipient configured, skipping" }));
    return;
  }

  const client = await getConnectedWhatsAppClient(supabase);
  if (!client) {
    console.log(JSON.stringify({ at: "worker.automations", level: "info", message: "daily-summary: WhatsApp not connected, skipping" }));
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
    console.error(
      JSON.stringify({ at: "worker.automations", level: "error", message: "daily-summary: send failed", error: errMsg(err) }),
    );
  }
}
