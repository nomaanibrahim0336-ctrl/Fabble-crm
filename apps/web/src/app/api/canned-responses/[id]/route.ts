import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/** DELETE /api/canned-responses/:id — remove a canned response (spec 6.5). */
export async function DELETE(_request: Request, { params }: RouteContext) {
  const check = await requireRole("inbox.send");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { error } = await supabase.from("canned_responses").delete().eq("id", params.id);
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ ok: true });
}
