import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const BUCKET = "branding";
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB — background photos run larger than a logo.
const ALLOWED: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/**
 * POST /api/settings/branding/background — owner-only upload of the dashboard
 * background image (multipart form, field `file`). Stores the image in the
 * public `branding` bucket and saves the resulting public URL on the
 * singleton `app_settings` row.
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
    return apiError(400, "BAD_TYPE", "Background image must be a PNG, JPG, WEBP or GIF image.");
  }
  if (file.size > MAX_BYTES) {
    return apiError(400, "TOO_LARGE", "Background image must be 5 MB or smaller.");
  }

  const supabase = createAdminClient();
  const path = `background-${Date.now()}.${ext}`;
  const bytes = new Uint8Array(await file.arrayBuffer());

  const { error: uploadError } = await supabase.storage.from(BUCKET).upload(path, bytes, {
    contentType: file.type,
    upsert: true,
  });
  if (uploadError) return apiError(500, "UPLOAD_FAILED", uploadError.message);

  const { data: publicData } = supabase.storage.from(BUCKET).getPublicUrl(path);
  const backgroundImageUrl = publicData.publicUrl;

  const { error: dbError } = await supabase
    .from("app_settings")
    .update({
      background_image_url: backgroundImageUrl,
      updated_at: new Date().toISOString(),
      updated_by: check.auth.profile.id,
    })
    .eq("id", true);
  if (dbError) return apiError(500, "DB_ERROR", dbError.message);

  return NextResponse.json({ ok: true, background_image_url: backgroundImageUrl });
}

/**
 * DELETE /api/settings/branding/background — owner-only removal of the
 * background image. Clears `background_image_url`; the underlying object is
 * left in the bucket (cheap, harmless).
 */
export async function DELETE() {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  const supabase = createAdminClient();
  const { error } = await supabase
    .from("app_settings")
    .update({
      background_image_url: null,
      updated_at: new Date().toISOString(),
      updated_by: check.auth.profile.id,
    })
    .eq("id", true);
  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({ ok: true, background_image_url: null });
}
