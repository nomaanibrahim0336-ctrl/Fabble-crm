import { NextResponse } from "next/server";
import { z } from "zod";
import { type FailedDeliveryCost } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const { searchParams } = new URL(request.url);
  const from = searchParams.get("from");
  const to = searchParams.get("to");

  const supabase = createClient();
  let query = supabase
    .from("failed_delivery_costs")
    .select("*, orders(order_number)")
    .order("created_at", { ascending: false })
    .limit(200);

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
