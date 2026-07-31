import { NextResponse } from "next/server";
import { z } from "zod";
import { type FailedDeliveryCost } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  reverse_shipping_cost: z.number().min(0).max(99_999_999).optional(),
  restocking_fee: z.number().min(0).max(99_999_999).optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const check = await requireRole("accounting.edit");
  if (!check.ok) return check.response;

  let body: unknown;
  try { body = await request.json(); } catch { return apiError(400, "INVALID_JSON", "Request body must be valid JSON."); }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return apiError(400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(" "));
  if (Object.keys(parsed.data).length === 0) return apiError(400, "VALIDATION_ERROR", "No fields to update.");

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("failed_delivery_costs").update(parsed.data).eq("id", params.id)
    .select("*").maybeSingle<FailedDeliveryCost>();

  if (error) return apiError(500, "DB_ERROR", error.message);
  if (!data) return apiError(404, "NOT_FOUND", "Failed delivery cost not found.");
  return NextResponse.json({ item: data });
}

export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  const check = await requireRole("accounting.edit");
  if (!check.ok) return check.response;

  const supabase = createAdminClient();
  const { error } = await supabase.from("failed_delivery_costs").delete().eq("id", params.id);
  if (error) return apiError(500, "DB_ERROR", error.message);
  return new NextResponse(null, { status: 204 });
}
