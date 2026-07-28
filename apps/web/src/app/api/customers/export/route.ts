import { COD_RISK_SCORES, type CodRiskScore } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { applyCustomerFilters } from "@/lib/query-filters";
import { createClient } from "@/lib/supabase/server";
import { buildXlsx, xlsxHeaders } from "@/lib/xlsx";

export const dynamic = "force-dynamic";

/**
 * Hard ceiling on exported rows. This route previously ran with no
 * `.limit()`/`.range()` at all -- every matching row was loaded into memory
 * and streamed into one `.xlsx` in a single response. At small data volumes
 * that's harmless; as the table grows it becomes an unbounded-memory
 * endpoint reachable by any authenticated `view`-role user. 10k rows is
 * generous for a spreadsheet a human will actually open and comfortably
 * covers realistic export use (a full customer list, a date-ranged order
 * batch) without removing pagination's actual job of bounding worst case.
 */
const MAX_EXPORT_ROWS = 10_000;

/**
 * GET /api/customers/export — export the customers list as `.xlsx` (spec
 * 11, Phase 4). Accepts the same `q`/`risk`/`segment` filters as
 * `GET /api/customers` but returns every matching row up to
 * {@link MAX_EXPORT_ROWS} (previously fully unbounded).
 */
export async function GET(request: Request) {
  const check = await requireRole("data.export");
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
    .order("last_order_at", { ascending: false, nullsFirst: false })
    .limit(MAX_EXPORT_ROWS);

  query = applyCustomerFilters(query, { risk, segment, q });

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
