import { NextResponse } from "next/server";
import { z } from "zod";
import { MARKETING_CHANNELS, type MarketingSpend } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  spend_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  channel: z.enum(MARKETING_CHANNELS).optional(),
  amount: z.number().positive().max(99_999_999).optional(),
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
    .from("marketing_spend").update(parsed.data).eq("id", params.id)
    .select("*").maybeSingle<MarketingSpend>();

  if (error) return apiError(500, "DB_ERROR", error.message);
  if (!data) return apiError(404, "NOT_FOUND", "Marketing spend entry not found.");
  return NextResponse.json({ item: data });
}

export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  const check = await requireRole("accounting.edit");
  if (!check.ok) return check.response;

  const supabase = createAdminClient();
  const { error } = await supabase.from("marketing_spend").delete().eq("id", params.id);
  if (error) return apiError(500, "DB_ERROR", error.message);
  return new NextResponse(null, { status: 204 });
}
