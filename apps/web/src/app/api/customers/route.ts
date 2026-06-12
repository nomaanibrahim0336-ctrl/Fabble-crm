import { NextResponse } from "next/server";
import { COD_RISK_SCORES, type CodRiskScore } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;

/**
 * GET /api/customers — list customers with filters (spec 6.3 / 8).
 *
 * Query params: `q` (search name/phone/city), `risk` (cod_risk_score),
 * `segment` (`repeat` = total_orders >= 2), `page` (1-based), `pageSize`.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim();
  const risk = url.searchParams.get("risk");
  const segment = url.searchParams.get("segment");
  const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number(url.searchParams.get("pageSize") ?? String(DEFAULT_PAGE_SIZE)) || DEFAULT_PAGE_SIZE),
  );

  if (risk && !COD_RISK_SCORES.includes(risk as CodRiskScore)) {
    return apiError(400, "INVALID_RISK", `Unknown cod_risk_score: ${risk}`);
  }

  const supabase = createClient();
  let query = supabase
    .from("customers")
    .select(
      "id, full_name, phone, city, total_orders, total_spent, total_returned, cod_risk_score, last_order_at, tags",
      { count: "exact" },
    )
    .order("last_order_at", { ascending: false, nullsFirst: false });

  if (risk) query = query.eq("cod_risk_score", risk);
  if (segment === "repeat") query = query.gte("total_orders", 2);
  if (q) {
    const escaped = q.replace(/[%,]/g, "");
    query = query.or(`full_name.ilike.%${escaped}%,phone.ilike.%${escaped}%,city.ilike.%${escaped}%`);
  }

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  query = query.range(from, to);

  const { data, error, count } = await query;
  if (error) {
    return apiError(500, "DB_ERROR", error.message);
  }

  return NextResponse.json({
    customers: data ?? [],
    total: count ?? 0,
    page,
    pageSize,
  });
}
