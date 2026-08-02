import type { SupabaseClient } from "@supabase/supabase-js";

export type AnalyticsGranularity = "day" | "hour" | "action";

export interface AnalyticsBucket {
  bucket: string;
  rule_id: string | null;
  rule_name: string | null;
  status: string;
  count: number;
  source: "generic" | "fulfillment";
}

interface RunRow {
  id: string;
  rule_id: string;
  status: string;
  created_at: string;
  detail: Record<string, unknown> | null;
  automation_rules: { name: string } | { name: string }[] | null;
}

interface FulfillmentRow {
  id: string;
  stage: string;
  event_type: string;
  created_at: string;
}

function ruleName(row: RunRow): string | null {
  const rel = row.automation_rules;
  if (!rel) return null;
  return Array.isArray(rel) ? rel[0]?.name ?? null : rel.name;
}

function bucketKey(iso: string, granularity: AnalyticsGranularity, status: string, ruleId: string | null): string {
  const d = new Date(iso);
  if (granularity === "day") {
    return `${d.toISOString().slice(0, 10)}|${ruleId ?? "_"}|${status}`;
  }
  if (granularity === "hour") {
    return `${d.toISOString().slice(0, 13)}:00:00.000Z|${ruleId ?? "_"}|${status}`;
  }
  // action: prefer detail.action.type when present
  return `${ruleId ?? "_"}|${status}`;
}

function bucketLabel(iso: string, granularity: AnalyticsGranularity): string {
  const d = new Date(iso);
  if (granularity === "day") return d.toISOString().slice(0, 10);
  if (granularity === "hour") return `${d.toISOString().slice(0, 13)}:00Z`;
  return "action";
}

/** Aggregates automation_runs (+ optional fulfillment events) into day/hour/action buckets. */
export async function loadAutomationAnalytics(
  supabase: SupabaseClient,
  opts: {
    granularity: AnalyticsGranularity;
    from: string;
    to: string;
    ruleId?: string | null;
    includeFulfillment?: boolean;
  },
): Promise<AnalyticsBucket[]> {
  const map = new Map<string, AnalyticsBucket>();

  let query = supabase
    .from("automation_runs")
    .select("id, rule_id, status, created_at, detail, automation_rules(name)")
    .gte("created_at", opts.from)
    .lte("created_at", opts.to)
    .order("created_at", { ascending: true })
    .limit(5000);

  if (opts.ruleId) query = query.eq("rule_id", opts.ruleId);

  const { data: runs, error } = await query.returns<RunRow[]>();
  if (error) throw new Error(error.message);

  for (const run of runs ?? []) {
    let status = run.status;
    if (opts.granularity === "action") {
      const actionType = (run.detail?.action as { type?: string } | undefined)?.type;
      const reason = typeof run.detail?.reason === "string" ? run.detail.reason : null;
      status = actionType ? `${run.status}:${actionType}` : reason ? `${run.status}:${reason}` : run.status;
    }
    const key = bucketKey(run.created_at, opts.granularity, status, run.rule_id);
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(key, {
        bucket: bucketLabel(run.created_at, opts.granularity),
        rule_id: run.rule_id,
        rule_name: ruleName(run),
        status,
        count: 1,
        source: "generic",
      });
    }
  }

  if (opts.includeFulfillment && !opts.ruleId) {
    const { data: events, error: fe } = await supabase
      .from("order_fulfillment_events")
      .select("id, stage, event_type, created_at")
      .gte("created_at", opts.from)
      .lte("created_at", opts.to)
      .order("created_at", { ascending: true })
      .limit(5000)
      .returns<FulfillmentRow[]>();
    if (!fe) {
      for (const ev of events ?? []) {
        const status = opts.granularity === "action" ? `${ev.stage}:${ev.event_type}` : ev.event_type;
        const key = `f|${bucketKey(ev.created_at, opts.granularity, status, ev.stage)}`;
        const existing = map.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          map.set(key, {
            bucket: bucketLabel(ev.created_at, opts.granularity),
            rule_id: null,
            rule_name: ev.stage,
            status,
            count: 1,
            source: "fulfillment",
          });
        }
      }
    }
  }

  return [...map.values()].sort((a, b) => a.bucket.localeCompare(b.bucket) || a.status.localeCompare(b.status));
}

export function analyticsToCsv(rows: AnalyticsBucket[]): string {
  const header = ["bucket", "source", "rule_id", "rule_name", "status", "count"];
  const lines = [header.join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.bucket,
        row.source,
        row.rule_id ?? "",
        csvEscape(row.rule_name ?? ""),
        csvEscape(row.status),
        String(row.count),
      ].join(","),
    );
  }
  return lines.join("\n");
}

function csvEscape(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}
