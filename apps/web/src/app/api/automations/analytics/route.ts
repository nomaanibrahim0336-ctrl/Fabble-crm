import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import {
  loadAutomationAnalytics,
  type AnalyticsGranularity,
} from "@/lib/automation-analytics";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/automations/analytics?granularity=day|hour|action&from=&to=&ruleId=&include=fulfillment
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const granularity = (url.searchParams.get("granularity") ?? "day") as AnalyticsGranularity;
  if (!["day", "hour", "action"].includes(granularity)) {
    return apiError(400, "INVALID_QUERY", "granularity must be day, hour, or action.");
  }

  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  if (!from || !to) {
    return apiError(400, "INVALID_QUERY", "from and to are required (ISO timestamps or YYYY-MM-DD).");
  }

  const fromIso = from.length === 10 ? `${from}T00:00:00.000Z` : from;
  const toIso = to.length === 10 ? `${to}T23:59:59.999Z` : to;
  const ruleId = url.searchParams.get("ruleId");
  const includeFulfillment = url.searchParams.get("include") === "fulfillment";

  try {
    const rows = await loadAutomationAnalytics(createClient(), {
      granularity,
      from: fromIso,
      to: toIso,
      ruleId,
      includeFulfillment,
    });
    return NextResponse.json({ granularity, from: fromIso, to: toIso, rows });
  } catch (error) {
    return apiError(500, "DB_ERROR", error instanceof Error ? error.message : String(error));
  }
}
