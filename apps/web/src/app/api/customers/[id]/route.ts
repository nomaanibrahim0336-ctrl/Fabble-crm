import { NextResponse } from "next/server";
import { COD_RISK_SCORES, type CodRiskScore } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/**
 * GET /api/customers/:id — Customer 360 (spec 6.3): profile plus every
 * order placed by this customer, most recent first.
 */
export async function GET(_request: Request, { params }: RouteContext) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .select("*")
    .eq("id", params.id)
    .maybeSingle();
  if (customerError) return apiError(500, "DB_ERROR", customerError.message);
  if (!customer) return apiError(404, "NOT_FOUND", "Customer not found.");

  const { data: orders, error: ordersError } = await supabase
    .from("orders")
    .select("id, order_number, status, channel, total, created_at")
    .eq("customer_id", customer.id)
    .order("created_at", { ascending: false });
  if (ordersError) return apiError(500, "DB_ERROR", ordersError.message);

  return NextResponse.json({ customer, orders: orders ?? [] });
}

/**
 * PATCH /api/customers/:id — edit notes, tags and the COD risk override
 * (spec 6.3). `cod_risk_score` may be set to `blocked` manually; `low`,
 * `medium` and `high` are otherwise derived automatically from return
 * history.
 */
export async function PATCH(request: Request, { params }: RouteContext) {
  const check = await requireRole("customers.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) {
    return apiError(400, "INVALID_BODY", "Request body must be JSON.");
  }

  const update: Record<string, unknown> = {};

  if ("notes" in body) {
    if (body.notes !== null && typeof body.notes !== "string") {
      return apiError(400, "INVALID_BODY", "'notes' must be a string or null.");
    }
    update.notes = body.notes;
  }

  if ("tags" in body) {
    if (
      !Array.isArray(body.tags) ||
      !body.tags.every((tag) => typeof tag === "string")
    ) {
      return apiError(400, "INVALID_BODY", "'tags' must be an array of strings.");
    }
    update.tags = body.tags;
  }

  if ("cod_risk_score" in body) {
    if (body.cod_risk_score !== null && !COD_RISK_SCORES.includes(body.cod_risk_score as CodRiskScore)) {
      return apiError(400, "INVALID_BODY", `'cod_risk_score' must be one of: ${COD_RISK_SCORES.join(", ")}.`);
    }
    update.cod_risk_score = body.cod_risk_score;
  }

  if (Object.keys(update).length === 0) {
    return apiError(400, "INVALID_BODY", "No editable fields provided.");
  }

  const supabase = createClient();
  const { data: updated, error } = await supabase
    .from("customers")
    .update(update)
    .eq("id", params.id)
    .select("*")
    .maybeSingle();
  if (error) return apiError(500, "DB_ERROR", error.message);
  if (!updated) return apiError(404, "NOT_FOUND", "Customer not found.");

  return NextResponse.json({ customer: updated });
}
