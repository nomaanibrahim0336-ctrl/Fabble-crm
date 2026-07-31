import { NextResponse } from "next/server";
import { z } from "zod";
import { EXPENSE_CATEGORIES, type Expense } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  category: z.enum(EXPENSE_CATEGORIES).optional(),
  amount: z.number().positive().max(99_999_999).optional(),
  description: z.string().trim().min(1).max(500).optional(),
  expense_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  reference: z.string().trim().max(255).nullable().optional(),
});

/** PATCH /api/accounting/expenses/[id] — owner/manager only. */
export async function PATCH(request: Request, { params }: { params: { id: string } }) {
  const check = await requireRole("accounting.edit");
  if (!check.ok) return check.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(" "));
  }
  if (Object.keys(parsed.data).length === 0) {
    return apiError(400, "VALIDATION_ERROR", "No fields to update.");
  }

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("expenses")
    .update(parsed.data)
    .eq("id", params.id)
    .select("*")
    .maybeSingle<Expense>();

  if (error) return apiError(500, "DB_ERROR", error.message);
  if (!data) return apiError(404, "NOT_FOUND", "Expense not found.");
  return NextResponse.json({ expense: data });
}

/** DELETE /api/accounting/expenses/[id] — owner/manager only. */
export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  const check = await requireRole("accounting.edit");
  if (!check.ok) return check.response;

  const supabase = createAdminClient();
  const { error } = await supabase.from("expenses").delete().eq("id", params.id);
  if (error) return apiError(500, "DB_ERROR", error.message);
  return new NextResponse(null, { status: 204 });
}
