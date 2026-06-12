import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

const MAX_RUNS = 50;

/**
 * GET /api/automations/:id/runs (spec 6.8) — most recent execution log
 * entries for a rule.
 */
export async function GET(_request: Request, { params }: RouteContext) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: runs, error } = await supabase
    .from("automation_runs")
    .select("id, entity_id, status, detail, created_at")
    .eq("rule_id", params.id)
    .order("created_at", { ascending: false })
    .limit(MAX_RUNS);
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ runs: runs ?? [] });
}
