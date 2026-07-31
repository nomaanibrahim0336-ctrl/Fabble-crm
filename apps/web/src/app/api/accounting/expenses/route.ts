import { NextResponse } from "next/server";
import { z } from "zod";
import { EXPENSE_CATEGORIES, type Expense } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const PAGE_LIMIT = 200;

const RELATION_DOES_NOT_EXIST = "42P01";

/**
 * GET /api/accounting/expenses
 * Query params: from (ISO date), to (ISO date), category, limit
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const { searchParams } = new URL(request.url);
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const category = searchParams.get("category");
  const limit = Math.min(Number(searchParams.get("limit") ?? PAGE_LIMIT), PAGE_LIMIT);

  const supabase = createClient();
  let query = supabase
    .from("expenses")
    .select("*")
    .order("expense_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(limit);

  if (from) query = query.gte("expense_date", from);
  if (to) query = query.lte("expense_date", to);
  if (category) query = query.eq("category", category);

  const { data, error } = await query.returns<Expense[]>();
  if (error) {
    if (error.code === RELATION_DOES_NOT_EXIST) {
      return NextResponse.json({ expenses: [], migration_required: true });
    }
    return apiError(500, "DB_ERROR", error.message);
  }

  return NextResponse.json({ expenses: data ?? [] });
}

const createSchema = z
  .object({
    category: z.enum(EXPENSE_CATEGORIES),
    amount: z.number().positive().max(99_999_999),
    description: z.string().trim().min(1).max(500),
    expense_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    reference: z.string().trim().max(255).nullable().optional(),
    product_id: z.string().uuid().nullable().optional(),
    product_name: z.string().trim().min(1).max(255).nullable().optional(),
    sample_quantity: z.number().int().positive().max(1_000_000).nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.category === "sampling") {
      if (!data.product_id) {
        ctx.addIssue({ code: "custom", message: "Product is required for sampling expenses.", path: ["product_id"] });
      }
      if (!data.sample_quantity) {
        ctx.addIssue({ code: "custom", message: "Sample quantity is required for sampling expenses.", path: ["sample_quantity"] });
      }
      if (!data.product_name?.trim()) {
        ctx.addIssue({ code: "custom", message: "Product name is required for sampling expenses.", path: ["product_name"] });
      }
    } else if (data.product_id || data.sample_quantity || data.product_name) {
      ctx.addIssue({ code: "custom", message: "Product fields are only allowed for sampling expenses." });
    }
  });

/**
 * POST /api/accounting/expenses — owner/manager only.
 */
export async function POST(request: Request) {
  const check = await requireRole("accounting.edit");
  if (!check.ok) return check.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(" "));
  }

  const { category, product_id, product_name, sample_quantity, ...rest } = parsed.data;
  const row = {
    ...rest,
    category,
    product_id: category === "sampling" ? product_id : null,
    product_name: category === "sampling" ? product_name?.trim() : null,
    sample_quantity: category === "sampling" ? sample_quantity : null,
    created_by: check.auth.profile.id,
  };

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("expenses")
    .insert(row)
    .select("*")
    .single<Expense>();

  if (error) return apiError(500, "DB_ERROR", error.message);

  if (category === "sampling" && product_id && sample_quantity) {
    const { error: rpcError } = await supabase.rpc("apply_sampling_cost", {
      p_product_id: product_id,
      p_amount: rest.amount,
      p_sample_quantity: sample_quantity,
      p_user_id: check.auth.profile.id,
    });
    if (rpcError) {
      await supabase.from("expenses").delete().eq("id", data.id);
      return apiError(500, "SAMPLING_COST_ERROR", rpcError.message);
    }
  }

  return NextResponse.json({ expense: data }, { status: 201 });
}
