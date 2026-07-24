import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/wa-templates — WhatsApp template list for the template manager
 * (spec 6.9) and the inbox template picker (spec 6.5). `?status=APPROVED`
 * narrows to sendable templates.
 */
export async function GET(request: Request) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const url = new URL(request.url);
  const status = url.searchParams.get("status");

  const supabase = createClient();
  let query = supabase
    .from("wa_templates")
    .select("id, name, language, category, body, variables, meta_template_id, status, updated_at")
    .order("name", { ascending: true })
    .limit(500);

  if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ templates: data ?? [] });
}
