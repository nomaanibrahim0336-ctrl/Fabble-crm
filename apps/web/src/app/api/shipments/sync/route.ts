import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { runCourierPortalSync } from "@/lib/courier-portal-sync";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/shipments/sync — manual "Sync now" bulk refresh (spec 5.5).
 */
export async function POST() {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const admin = createAdminClient();
  const result = await runCourierPortalSync(admin, `user:${check.auth.user.id}`);

  if (result.couriers.length === 0) {
    return apiError(
      503,
      "COURIER_UNAVAILABLE",
      "No courier with bulk sync support (Leopards or PostEx) is connected. Connect one in Settings → Integrations.",
    );
  }

  return NextResponse.json(result);
}
