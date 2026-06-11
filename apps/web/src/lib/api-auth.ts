import { NextResponse } from "next/server";
import { can, type Capability } from "@fabble/shared";

import { getCurrentProfile, type CurrentProfile } from "@/lib/auth";

/**
 * API-layer RBAC guard (enforcement layer 2 of 3 — RLS is layer 1, UI is
 * layer 3). Errors follow spec section 8: `{ error: { code, message } }`.
 */

export function apiError(
  status: number,
  code: string,
  message: string,
): NextResponse {
  return NextResponse.json({ error: { code, message } }, { status });
}

export type RoleCheckResult =
  | { ok: true; auth: CurrentProfile }
  | { ok: false; response: NextResponse };

/**
 * Verifies the session, loads the caller's profile and checks the requested
 * capability. Usage in a route handler:
 *
 *   const check = await requireRole("orders.write");
 *   if (!check.ok) return check.response;
 *   const { user, profile } = check.auth;
 */
export async function requireRole(
  capability: Capability,
): Promise<RoleCheckResult> {
  const auth = await getCurrentProfile();

  if (!auth) {
    return {
      ok: false,
      response: apiError(401, "UNAUTHENTICATED", "Authentication required."),
    };
  }

  if (!can(auth.profile.role, capability)) {
    return {
      ok: false,
      response: apiError(
        403,
        "FORBIDDEN",
        `Your role (${auth.profile.role}) is not allowed to perform '${capability}'.`,
      ),
    };
  }

  return { ok: true, auth };
}
