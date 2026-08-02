import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Rows per source query — the merged, sorted feed is capped at this total. */
const FEED_LIMIT = 100;

interface AutomationRunRow {
  id: string;
  rule_id: string;
  entity_id: string;
  status: string;
  detail: Record<string, unknown> | null;
  created_at: string;
  automation_rules: { name: string; trigger: string } | { name: string; trigger: string }[] | null;
}

interface FulfillmentEventRow {
  id: string;
  order_id: string;
  stage: string;
  event_type: string;
  detail: Record<string, unknown> | null;
  created_at: string;
}

export interface ActivityFeedItem {
  id: string;
  source: "generic" | "fulfillment";
  created_at: string;
  /** Rule name (generic) or stage label (fulfillment). */
  label: string;
  /** Event/status word — "success"/"failed"/"skipped" (generic) or the event_type (fulfillment). */
  outcome: string;
  order_number: string | null;
  detail: Record<string, unknown> | null;
}

/**
 * GET /api/automation-activity — the unified "Automation Activity" feed
 * (Settings tab): merges `automation_runs` (the generic rule-builder engine)
 * and `order_fulfillment_events` (the Order Fulfillment Automation), newest
 * first. The admin page polls this every ~20s for a near-live view rather
 * than a Supabase Realtime subscription — simpler, and good enough for an
 * ops dashboard glanced at during business hours.
 */
/** Postgres "relation does not exist". Distinguished so a missing fulfillment table degrades to partial results instead of a 500. */
const RELATION_DOES_NOT_EXIST = "42P01";

export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const cursor = url.searchParams.get("cursor"); // ISO created_at — fetch older than this

  const supabase = createClient();

  let runsQuery = supabase
    .from("automation_runs")
    .select("id, rule_id, entity_id, status, detail, created_at, automation_rules(name, trigger)")
    .order("created_at", { ascending: false })
    .limit(FEED_LIMIT);
  let eventsQuery = supabase
    .from("order_fulfillment_events")
    .select("id, order_id, stage, event_type, detail, created_at")
    .order("created_at", { ascending: false })
    .limit(FEED_LIMIT);

  if (from) {
    runsQuery = runsQuery.gte("created_at", from);
    eventsQuery = eventsQuery.gte("created_at", from);
  }
  if (to) {
    runsQuery = runsQuery.lte("created_at", to);
    eventsQuery = eventsQuery.lte("created_at", to);
  }
  if (cursor) {
    runsQuery = runsQuery.lt("created_at", cursor);
    eventsQuery = eventsQuery.lt("created_at", cursor);
  }

  const [runsResult, eventsResult] = await Promise.all([
    runsQuery.returns<AutomationRunRow[]>(),
    eventsQuery.returns<FulfillmentEventRow[]>(),
  ]);

  // Real DB errors on the generic-runs source still 500 (that table has
  // existed for many releases; a failure there is a real regression).
  if (runsResult.error) return apiError(500, "DB_ERROR", runsResult.error.message);
  // Fulfillment table missing means the migration for that feature has not
  // been applied to this database yet. Degrade to "no fulfillment events" so
  // the generic-engine half of the feed still renders, rather than blanking
  // out the whole activity tab.
  const fulfillmentMissing = eventsResult.error?.code === RELATION_DOES_NOT_EXIST;
  if (eventsResult.error && !fulfillmentMissing) {
    return apiError(500, "DB_ERROR", eventsResult.error.message);
  }

  const runs = runsResult.data ?? [];
  const events = eventsResult.data ?? [];

  // Both `automation_runs.entity_id` (only sometimes an order — cart.abandoned
  // fires on a checkout) and `order_fulfillment_events.order_id` are resolved
  // to a human-readable order_number in one batched lookup rather than N+1
  // per-row queries.
  const candidateIds = Array.from(new Set([...runs.map((r) => r.entity_id), ...events.map((e) => e.order_id)]));
  const orderNumberById = new Map<string, string>();
  if (candidateIds.length > 0) {
    const { data: orders, error: ordersError } = await supabase
      .from("orders")
      .select("id, order_number")
      .in("id", candidateIds)
      .returns<{ id: string; order_number: string | null }[]>();
    if (ordersError) return apiError(500, "DB_ERROR", ordersError.message);
    for (const order of orders ?? []) {
      if (order.order_number) orderNumberById.set(order.id, order.order_number);
    }
  }

  const runItems: ActivityFeedItem[] = runs.map((run) => {
    const rule = Array.isArray(run.automation_rules) ? (run.automation_rules[0] ?? null) : run.automation_rules;
    return {
      id: `generic:${run.id}`,
      source: "generic",
      created_at: run.created_at,
      label: rule ? `${rule.name} (${rule.trigger})` : "Automation rule",
      outcome: run.status,
      order_number: orderNumberById.get(run.entity_id) ?? null,
      detail: run.detail,
    };
  });

  const eventItems: ActivityFeedItem[] = events.map((event) => ({
    id: `fulfillment:${event.id}`,
    source: "fulfillment",
    created_at: event.created_at,
    label: event.stage,
    outcome: event.event_type,
    order_number: orderNumberById.get(event.order_id) ?? null,
    detail: event.detail,
  }));

  const merged = [...runItems, ...eventItems]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, FEED_LIMIT);

  const nextCursor = merged.length > 0 ? merged[merged.length - 1]!.created_at : null;

  return NextResponse.json({
    items: merged,
    fulfillment_missing: fulfillmentMissing,
    next_cursor: nextCursor,
  });
}
