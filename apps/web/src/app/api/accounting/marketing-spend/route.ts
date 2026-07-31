import { NextResponse } from "next/server";
import { z } from "zod";
import { MARKETING_CHANNELS, type MarketingSpend } from "@fabble/shared";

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
    .from("marketing_spend")
    .select("*")
    .order("spend_date", { ascending: false })
    .limit(200);

  if (from) query = query.gte("spend_date", from);
  if (to) query = query.lte("spend_date", to);

  const { data, error } = await query.returns<MarketingSpend[]>();
  if (error) return apiError(500, "DB_ERROR", error.message);
  return NextResponse.json({ items: data ?? [] });
}

const createSchema = z.object({
  spend_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  channel: z.enum(MARKETING_CHANNELS),
  amount: z.number().positive().max(99_999_999),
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
    .from("marketing_spend")
    .insert({ ...parsed.data, created_by: check.auth.profile.id })
    .select("*")
    .single<MarketingSpend>();

  if (error) return apiError(500, "DB_ERROR", error.message);
  return NextResponse.json({ item: data }, { status: 201 });
}
