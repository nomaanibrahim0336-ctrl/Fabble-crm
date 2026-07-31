import { NextResponse } from "next/server";
import { z } from "zod";
import { type FailedDeliveryCost } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Exclusive upper bound for an inclusive `YYYY-MM-DD` end date on a timestamptz column. */
function exclusiveDayEnd(date: string): string {
  return new Date(new Date(`${date}T00:00:00.000Z`).getTime() + 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const { searchParams } = new URL(request.url);
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  if ((from && !DATE_RE.test(from)) || (to && !DATE_RE.test(to))) {
    return apiError(400, "VALIDATION_ERROR", "from and to must be YYYY-MM-DD dates.");
  }

  const supabase = createClient();
  let query = supabase
    .from("failed_delivery_costs")
    .select("*, orders!inner(order_number)")
    .is("orders.deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(200);

  // `pl_failed_delivery` attributes a loss to the order's placement date, so the
  // list stays consistent with the P&L line it backs.
  if (from) query = query.gte("orders.created_at", from);
  if (to) query = query.lt("orders.created_at", exclusiveDayEnd(to));

  const { data, error } = await query;
  if (error) return apiError(500, "DB_ERROR", error.message);
  return NextResponse.json({ items: data ?? [] });
}

const createSchema = z.object({
  order_id: z.string().uuid(),
  reverse_shipping_cost: z.number().min(0).max(99_999_999),
  restocking_fee: z.number().min(0).max(99_999_999),
  notes: z.string().trim().max(500).nullable().optional(),
});

export async function POST(request: Request) {
  const check = await requireRole("accounting.edit");
  if (!check.ok) return check.response;

  let body: unknown;
  try { body = await request.json(); } catch { return apiError(400, "INVALID_JSON", "Request body must be valid JSON."); }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) return apiError(400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(" "));

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("failed_delivery_costs")
    .insert({ ...parsed.data, created_by: check.auth.profile.id })
    .select("*")
    .single<FailedDeliveryCost>();

  if (error) {
    if (error.code === "23505") return apiError(409, "DUPLICATE", "Failed delivery cost already recorded for this order.");
    return apiError(500, "DB_ERROR", error.message);
  }
  return NextResponse.json({ item: data }, { status: 201 });
}
