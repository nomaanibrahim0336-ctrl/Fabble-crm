import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface ProductOption {
  id: string;
  title: string;
}

/**
 * GET /api/accounting/products — product list for sampling expense picker.
 */
export async function GET() {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data, error } = await supabase
    .from("products")
    .select("id, title")
    .is("deleted_at", null)
    .order("title", { ascending: true })
    .limit(500);

  if (error) return apiError(500, "DB_ERROR", error.message);

  const products: ProductOption[] = (data ?? []).map((p) => ({
    id: p.id,
    title: p.title?.trim() || "Untitled product",
  }));

  return NextResponse.json({ products });
}
