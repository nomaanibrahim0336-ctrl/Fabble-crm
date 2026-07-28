import { NextResponse } from "next/server";
import { z } from "zod";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  app_name: z.string().trim().min(1, "Name is required.").max(60, "Name is too long (max 60 chars)."),
  app_tagline: z.string().trim().max(120, "Tagline is too long (max 120 chars).").optional(),
  background_opacity: z.number().int().min(0).max(100).optional(),
  dashboard_logo_size_px: z.number().int().min(32).max(160).optional(),
});

/**
 * PATCH /api/settings/branding — owner-only update of the workspace name and
 * tagline (Settings → Branding). The logo is handled by the sibling
 * `/logo` route. Writes go through the service-role client; authorization is
 * enforced here via requireRole.
 */
export async function PATCH(request: Request) {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues.map((issue) => issue.message).join(" "),
    );
  }

  const supabase = createAdminClient();
  const update: Record<string, unknown> = {
    app_name: parsed.data.app_name,
    app_tagline: parsed.data.app_tagline || "Ecommerce Operations Hub",
    updated_at: new Date().toISOString(),
    updated_by: check.auth.profile.id,
  };
  if (parsed.data.background_opacity !== undefined) {
    update.background_opacity = parsed.data.background_opacity;
  }
  if (parsed.data.dashboard_logo_size_px !== undefined) {
    update.dashboard_logo_size_px = parsed.data.dashboard_logo_size_px;
  }

  const { error } = await supabase.from("app_settings").update(update).eq("id", true);

  if (error) return apiError(500, "DB_ERROR", error.message);

  return NextResponse.json({
    ok: true,
    app_name: parsed.data.app_name,
    app_tagline: parsed.data.app_tagline || "Ecommerce Operations Hub",
    background_opacity: parsed.data.background_opacity,
    dashboard_logo_size_px: parsed.data.dashboard_logo_size_px,
  });
}
