import { NextResponse } from "next/server";

import { requireRole } from "@/lib/api-auth";

export const dynamic = "force-dynamic";

/**
 * GET /api/me — the authenticated caller's profile.
 *
 * Reference implementation of the `requireRole` guard; errors follow the
 * spec section 8 shape `{ error: { code, message } }`.
 */
export async function GET() {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const { user, profile } = check.auth;

  return NextResponse.json({
    id: profile.id,
    email: user.email,
    full_name: profile.full_name,
    role: profile.role,
    is_active: profile.is_active,
  });
}
