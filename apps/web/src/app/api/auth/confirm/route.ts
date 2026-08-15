import { NextResponse, type NextRequest } from "next/server";

import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * GET /api/auth/confirm
 *
 * Supabase redirects the "reset password" email link here with a PKCE
 * `?code=`. The visitor has no session yet, so this route is whitelisted in
 * middleware.ts's PUBLIC_API_PREFIXES. Exchanging the code sets the session
 * cookie (via the server client's cookie handlers), which is what lets
 * /reset-password — a normal authenticated page — render afterwards.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");

  if (code) {
    const supabase = createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}/reset-password`);
    }
  }

  const loginUrl = new URL("/login", origin);
  loginUrl.searchParams.set("error", "Reset link is invalid or has expired.");
  return NextResponse.redirect(loginUrl);
}
