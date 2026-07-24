import { NextResponse } from "next/server";
import { z } from "zod";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const LANGUAGES = ["en", "ur"] as const;

/** GET /api/canned-responses — the shared Roman Urdu / English reply library (spec 6.5). */
export async function GET() {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data, error } = await supabase
    .from("canned_responses")
    .select("id, title, body, language, created_at")
    .order("title", { ascending: true })
    .limit(500);
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ canned_responses: data ?? [] });
}

const createSchema = z.strictObject({
  title: z.string().trim().min(1, "Title is required."),
  body: z.string().trim().min(1, "Body is required."),
  language: z.enum(LANGUAGES).default("en"),
});

/** POST /api/canned-responses — add a canned response (spec 6.5). */
export async function POST(request: Request) {
  const check = await requireRole("inbox.send");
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

  const supabase = createClient();
  const { data, error } = await supabase
    .from("canned_responses")
    .insert({ ...parsed.data, created_by: check.auth.profile.id })
    .select("id, title, body, language, created_at")
    .single();
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ canned_response: data });
}
