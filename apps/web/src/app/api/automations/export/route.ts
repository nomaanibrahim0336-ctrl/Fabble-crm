import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import {
  analyticsToCsv,
  loadAutomationAnalytics,
  type AnalyticsGranularity,
} from "@/lib/automation-analytics";
import { buildXlsx, xlsxHeaders } from "@/lib/xlsx";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/automations/export?format=csv|xlsx&granularity=day|hour|action&from=&to=
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const format = url.searchParams.get("format") ?? "csv";
  if (format !== "csv" && format !== "xlsx") {
    return apiError(400, "INVALID_QUERY", "format must be csv or xlsx.");
  }

  const granularity = (url.searchParams.get("granularity") ?? "day") as AnalyticsGranularity;
  if (!["day", "hour", "action"].includes(granularity)) {
    return apiError(400, "INVALID_QUERY", "granularity must be day, hour, or action.");
  }

  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (!from || !to) {
    return apiError(400, "INVALID_QUERY", "from and to are required.");
  }

  const fromIso = from.length === 10 ? `${from}T00:00:00.000Z` : from;
  const toIso = to.length === 10 ? `${to}T23:59:59.999Z` : to;
  const ruleId = url.searchParams.get("ruleId");
  const includeFulfillment = url.searchParams.get("include") === "fulfillment";

  let rows;
  try {
    rows = await loadAutomationAnalytics(createClient(), {
      granularity,
      from: fromIso,
      to: toIso,
      ruleId,
      includeFulfillment,
    });
  } catch (error) {
    return apiError(500, "DB_ERROR", error instanceof Error ? error.message : String(error));
  }

  const stamp = fromIso.slice(0, 10);
  if (format === "csv") {
    const csv = analyticsToCsv(rows);
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="automation-analytics-${granularity}-${stamp}.csv"`,
      },
    });
  }

  const buffer = await buildXlsx(
    "Analytics",
    [
      { header: "Bucket", key: "bucket", width: 22 },
      { header: "Source", key: "source", width: 14 },
      { header: "Rule ID", key: "rule_id", width: 36 },
      { header: "Rule name", key: "rule_name", width: 28 },
      { header: "Status", key: "status", width: 24 },
      { header: "Count", key: "count", width: 10 },
    ],
    rows.map((r) => ({
      bucket: r.bucket,
      source: r.source,
      rule_id: r.rule_id ?? "",
      rule_name: r.rule_name ?? "",
      status: r.status,
      count: r.count,
    })),
  );

  return new NextResponse(new Uint8Array(buffer), {
    headers: xlsxHeaders(`automation-analytics-${granularity}-${stamp}.xlsx`),
  });
}
