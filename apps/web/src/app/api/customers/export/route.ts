import { COD_RISK_SCORES, type CodRiskScore } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";
import { buildXlsx, xlsxHeaders } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

/**
 * GET /api/customers/export — export the customers list as `.xlsx` (spec
 * 11, Phase 4). Accepts the same `q`/`risk`/`segment` filters as
 * `GET /api/customers` but returns every matching row (no pagination).
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim();
  const risk = url.searchParams.get("risk");
  const segment = url.searchParams.get("segment");

  if (risk && !COD_RISK_SCORES.includes(risk as CodRiskScore)) {
    return apiError(400, "INVALID_RISK", `Unknown cod_risk_score: ${risk}`);
  }

  const supabase = createClient();
  let query = supabase
    .from("customers")
    .select("full_name, phone, city, total_orders, total_spent, total_returned, cod_risk_score, last_order_at, tags")
    .order("last_order_at", { ascending: false, nullsFirst: false });

  if (risk) query = query.eq("cod_risk_score", risk);
  if (segment === "repeat") query = query.gte("total_orders", 2);
  if (q) {
    const escaped = q.replace(/[%,]/g, "");
    query = query.or(`full_name.ilike.%${escaped}%,phone.ilike.%${escaped}%,city.ilike.%${escaped}%`);
  }

  const { data, error } = await query;
  if (error) return apiError(500, "DB_ERROR", error.message);

  const rows = (data ?? []).map((c) => ({
    full_name: c.full_name,
    phone: c.phone,
    city: c.city,
    total_orders: c.total_orders,
    total_spent: c.total_spent,
    total_returned: c.total_returned,
    cod_risk_score: c.cod_risk_score,
    last_order_at: c.last_order_at,
    tags: Array.isArray(c.tags) ? c.tags.join(", ") : "",
  }));

  const buffer = await buildXlsx("Customers", [
    { header: "Name", key: "full_name", width: 24 },
    { header: "Phone", key: "phone", width: 16 },
    { header: "City", key: "city", width: 16 },
    { header: "Total orders", key: "total_orders", width: 14 },
    { header: "Total spent", key: "total_spent", width: 14 },
    { header: "Total returned", key: "total_returned", width: 14 },
    { header: "COD risk", key: "cod_risk_score", width: 12 },
    { header: "Last order at", key: "last_order_at", width: 22 },
    { header: "Tags", key: "tags", width: 24 },
  ], rows);

  return new Response(new Uint8Array(buffer), { headers: xlsxHeaders("customers.xlsx") });
}
