import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const BUCKET = "branding";
const MAX_BYTES = 1024 * 1024; // 1 MB — a logo should be small.
// SVG deliberately excluded: it's stored in a public bucket and served back
// with its declared content-type, and an SVG can carry a <script> that runs
// if the URL is opened directly or embedded via <object>/<iframe> anywhere —
// a stored-XSS vector for zero real benefit (raster formats cover every
// logo use case here).
const ALLOWED: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/**
 * POST /api/settings/branding/logo — owner-only logo upload (multipart form,
 * field `file`). Stores the image in the public `branding` bucket and saves the
 * resulting public URL on the singleton `app_settings` row.
 */
export async function POST(request: Request) {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return apiError(400, "INVALID_FORM", "Expected a multipart form upload.");
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return apiError(400, "NO_FILE", "No image file was provided.");
  }
  const ext = ALLOWED[file.type];
  if (!ext) {
    return apiError(400, "BAD_TYPE", "Logo must be a PNG, JPG, WEBP or GIF image.");
  }
  if (file.size > MAX_BYTES) {
    return apiError(400, "TOO_LARGE", "Logo must be 1 MB or smaller.");
  }

  const supabase = createAdminClient();
  const path = `logo-${Date.now()}.${ext}`;
  const bytes = new Uint8Array(await file.arrayBuffer());

  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, bytes, {
    contentType: file.type,
    upsert: true,
  });
  if (uploadError) return apiError(500, "UPLOAD_FAILED", uploadError.message);

  const { data: publicData } = supabase.storage.from(BUCKET).getPublicUrl(path);
  const logoUrl = publicData.publicUrl;

  const { error: dbError } = await supabase
    .from("app_settings")
    .update({ logo_url: logoUrl, updated_at: new Date().toISOString(), updated_by: check.auth.profile.id })
    .eq("id", true);
  if (dbError) return apiError(500, "DB_ERROR", dbError.message);

  return NextResponse.json({ ok: true, logo_url: logoUrl });
}

/**
 * DELETE /api/settings/branding/logo — owner-only removal of the logo. Clears
 * `logo_url`; the underlying object is left in the bucket (cheap, harmless).
 */
export async function DELETE() {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("app_settings")
    .update({ logo_url: null, updated_at: new Date().toISOString(), updated_by: check.auth.profile.id })
    .eq("id", true);
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ ok: true, logo_url: null });
}
