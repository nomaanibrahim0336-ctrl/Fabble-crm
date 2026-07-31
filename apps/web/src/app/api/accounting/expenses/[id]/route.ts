import { NextResponse } from "next/server";
import { z } from "zod";
import { EXPENSE_CATEGORIES, type Expense } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const patchSchema = z
  .object({
    category: z.enum(EXPENSE_CATEGORIES).optional(),
    amount: z.number().positive().max(99_999_999).optional(),
    description: z.string().trim().min(1).max(500).optional(),
    expense_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    reference: z.string().trim().max(255).nullable().optional(),
    product_id: z.string().uuid().nullable().optional(),
    product_name: z.string().trim().min(1).max(255).nullable().optional(),
    sample_quantity: z.number().int().positive().max(1_000_000).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const samplingFields = [data.product_id, data.product_name, data.sample_quantity].filter(
      (v) => v !== undefined,
    );
    if (data.category && data.category !== "sampling" && samplingFields.length > 0) {
      ctx.addIssue({ code: "custom", message: "Product fields are only allowed for sampling expenses." });
    }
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

  const { data: existing } = await supabase
    .from("expenses")
    .select("category, amount, product_id, sample_quantity")
    .eq("id", params.id)
    .maybeSingle<Pick<Expense, "category" | "amount" | "product_id" | "sample_quantity">>();

  if (!existing) return apiError(404, "NOT_FOUND", "Expense not found.");

  const nextCategory = parsed.data.category ?? existing.category;
  if (nextCategory === "sampling") {
    const forbidden = ["amount", "product_id", "product_name", "sample_quantity", "category"].some(
      (k) => k in parsed.data,
    );
    if (forbidden) {
      return apiError(
        400,
        "VALIDATION_ERROR",
        "Sampling expenses cannot be edited for amount, product, or quantity (cost is already applied to product costing). Edit description, date, or reference only.",
      );
    }
  }

  const { product_id, product_name, sample_quantity, ...rest } = parsed.data;
  const update = {
    ...rest,
    ...(product_id !== undefined ? { product_id } : {}),
    ...(product_name !== undefined ? { product_name } : {}),
    ...(sample_quantity !== undefined ? { sample_quantity } : {}),
  };

  const { data, error } = await supabase
    .from("expenses")
    .update(update)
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

  const { data: existing } = await supabase
    .from("expenses")
    .select("category")
    .eq("id", params.id)
    .maybeSingle<Pick<Expense, "category">>();

  if (existing?.category === "sampling") {
    return apiError(
      400,
      "VALIDATION_ERROR",
      "Sampling expenses cannot be deleted because the cost has been applied to product costing.",
    );
  }

  const { error } = await supabase.from("expenses").delete().eq("id", params.id);
  if (error) return apiError(500, "DB_ERROR", error.message);
  return new NextResponse(null, { status: 204 });
}
