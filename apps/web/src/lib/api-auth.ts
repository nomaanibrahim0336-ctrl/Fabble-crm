import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { can, createLogger, type Capability } from "@fabble/shared";

import { getCurrentProfile, type CurrentProfile } from "@/lib/auth";

/**
 * API-layer RBAC guard (enforcement layer 2 of 3 — RLS is layer 1, UI is
 * layer 3). Errors follow spec section 8: `{ error: { code, message } }`.
 */

const log = createLogger("api.error");

/**
 * Builds the `{ error: { code, message } }` response. For 5xx statuses in
 * production, `message` is almost always a raw PostgREST/driver error
 * string (the ~130 call sites of the form
 * `apiError(500, "DB_ERROR", error.message)`) — returning that verbatim
 * discloses schema detail (constraint/column names) and, on a route like
 * orders' phone-uniqueness check, turns a 500 into a customer-enumeration
 * oracle. In production a 5xx message is replaced with a generic one and
 * logged server-side with a correlation id instead; 4xx messages (validation,
 * auth, not-found) are caller-facing by design and pass through unchanged in
 * every environment.
 */
export function apiError(
  status: number,
  code: string,
  message: string,
): NextResponse {
  if (status >= 500 && process.env.NODE_ENV === "production") {
    const correlationId = randomUUID();
    log("error", "internal error redacted from response", { correlationId, status, code, message });
    return NextResponse.json(
      { error: { code, message: "An internal error occurred.", correlationId } },
      { status },
    );
  }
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
