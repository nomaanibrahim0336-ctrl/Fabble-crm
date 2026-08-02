import type { Queue } from "bullmq";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  AUTOMATION_JOB_OPTIONS,
  isScheduleDueAt,
  log,
  scheduleSlotKey,
  type AutomationAction,
  type AutomationQueueJob,
  type AutomationScheduleMode,
  type AutomationTrigger,
  type AutomationTriggerJob,
} from "@fabble/shared";

import { loadAutomationClockSettings } from "./clock-schedulers";

interface ScheduledRuleRow {
  id: string;
  trigger: AutomationTrigger;
  actions: AutomationAction[] | null;
  schedule_mode: AutomationScheduleMode;
  schedule_time: string | null;
  timezone: string;
}

const UNIQUE_VIOLATION = "23505";

/**
 * Evaluates active hourly/daily rules and enqueues automation triggers for
 * due slots. Idempotent per (rule_id, slot_key) via automation_schedule_firings.
 */
export async function runAutomationScheduleTick(
  supabase: SupabaseClient,
  automationsQueue: Queue<AutomationQueueJob>,
  now: Date = new Date(),
): Promise<{ fired: number; skipped: number }> {
  const clock = await loadAutomationClockSettings(supabase);
  if (!clock.schedule_tick_enabled) {
    return { fired: 0, skipped: 0 };
  }

  const { data: rules, error } = await supabase
    .from("automation_rules")
    .select("id, trigger, actions, schedule_mode, schedule_time, timezone")
    .eq("is_active", true)
    .in("schedule_mode", ["hourly", "daily"])
    .returns<ScheduledRuleRow[]>();
  if (error) throw new Error(error.message);

  let fired = 0;
  let skipped = 0;

  for (const rule of rules ?? []) {
    if (!isScheduleDueAt(rule.schedule_mode, rule.schedule_time, rule.timezone || "UTC", now)) {
      skipped += 1;
      continue;
    }
    const slot = scheduleSlotKey(
      rule.schedule_mode,
      rule.schedule_time!,
      rule.timezone || "UTC",
      now,
    );

    const claimed = await claimScheduleSlot(supabase, rule.id, slot);
    if (!claimed) {
      skipped += 1;
      continue;
    }

    const entityIds = await resolveScheduleEntities(supabase, rule);
    if (entityIds.length === 0) {
      // Still count as a successful slot claim so we don't retry every minute.
      log("info", "worker.automations.schedule-tick", "due slot with no entities", {
        ruleId: rule.id,
        trigger: rule.trigger,
        slot,
      });
      fired += 1;
      continue;
    }

    for (const entityId of entityIds) {
      const job: AutomationTriggerJob = {
        trigger: rule.trigger,
        entityId,
        onlyRuleId: rule.id,
      };
      try {
        await automationsQueue.add(`${rule.trigger}:scheduled`, job, {
          ...AUTOMATION_JOB_OPTIONS,
          jobId: `${rule.trigger}|sched|${rule.id}|${entityId}|${slot}`,
        });
      } catch (err) {
        log("error", "worker.automations.schedule-tick", "enqueue failed", {
          ruleId: rule.id,
          entityId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    fired += 1;
  }

  if (fired > 0) {
    log("info", "worker.automations.schedule-tick", "tick complete", { fired, skipped });
  }
  return { fired, skipped };
}

async function claimScheduleSlot(
  supabase: SupabaseClient,
  ruleId: string,
  slotKey: string,
): Promise<boolean> {
  const { error } = await supabase
    .from("automation_schedule_firings")
    .insert({ rule_id: ruleId, slot_key: slotKey });
  if (!error) return true;
  if (error.code === UNIQUE_VIOLATION) return false;
  throw new Error(error.message);
}

/**
 * Resolves entity IDs to fire for a scheduled rule, based on its trigger.
 * Caps batch size to avoid stampeding WhatsApp on a misconfigured daily rule.
 */
async function resolveScheduleEntities(
  supabase: SupabaseClient,
  rule: ScheduledRuleRow,
): Promise<string[]> {
  const LIMIT = 100;

  switch (rule.trigger) {
    case "order.no_confirmation_24h": {
      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data } = await supabase
        .from("orders")
        .select("id")
        .in("status", ["new", "confirming"])
        .lt("created_at", cutoff)
        .limit(LIMIT);
      return (data ?? []).map((r) => r.id as string);
    }
    case "cart.abandoned": {
      const cutoff = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
      const { data } = await supabase
        .from("checkouts")
        .select("id")
        .is("completed_at", null)
        .is("recovery_sent_at", null)
        .lt("shopify_updated_at", cutoff)
        .limit(LIMIT);
      return (data ?? []).map((r) => r.id as string);
    }
    case "shipment.out_for_delivery":
    case "shipment.delivered":
    case "shipment.failed_attempt":
    case "shipment.booked": {
      const statusMap: Record<string, string> = {
        "shipment.out_for_delivery": "out_for_delivery",
        "shipment.delivered": "delivered",
        "shipment.failed_attempt": "failed_attempt",
        "shipment.booked": "booked",
      };
      const status = statusMap[rule.trigger];
      const { data } = await supabase
        .from("shipments")
        .select("order_id")
        .eq("status", status)
        .order("updated_at", { ascending: false })
        .limit(LIMIT);
      const ids = [...new Set((data ?? []).map((r) => r.order_id as string).filter(Boolean))];
      return ids;
    }
    case "order.created":
    case "order.confirmed": {
      const status = rule.trigger === "order.confirmed" ? "confirmed" : "new";
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { data } = await supabase
        .from("orders")
        .select("id")
        .eq("status", status)
        .gte("created_at", since)
        .limit(LIMIT);
      return (data ?? []).map((r) => r.id as string);
    }
    default:
      return [];
  }
}
