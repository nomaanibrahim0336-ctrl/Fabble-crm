import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Session-refreshing auth middleware (@supabase/ssr pattern).
 *
 * - Refreshes the Supabase session cookie on every matched request.
 * - Anonymous visitors are redirected to /login (pages) or get a 401 in the
 *   spec section 8 error shape (API routes).
 * - Authenticated users visiting /login or /signup are sent to /.
 *
 * Public paths: /login, /signup, /forgot-password, the signature-verified
 * webhook receivers (/api/webhooks/*, /api/inbound/*), the Vercel cron wake
 * tick (/api/cron/*, secured by CRON_SECRET), the health/readiness probes
 * (/api/health, /api/ready) a load balancer/orchestrator hits with no
 * session, and /api/auth/* (the Supabase password-recovery link exchange —
 * the visitor has no session yet when it runs).
 */

const AUTH_PAGES = ["/login", "/signup", "/forgot-password"];
const PUBLIC_PAGES = ["/privacy", "/api/health", "/api/ready"];
const PUBLIC_API_PREFIXES = ["/api/webhooks/", "/api/inbound/", "/api/cron/", "/api/auth/"];

function isPublicPath(pathname: string): boolean {
  return (
    AUTH_PAGES.includes(pathname) ||
    PUBLIC_PAGES.includes(pathname) ||
    PUBLIC_API_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const url =
    process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const anonKey =
    process.env.SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
    "";

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(
        cookiesToSet: { name: string; value: string; options: CookieOptions }[],
      ) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value),
        );
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options),
        );
      },
    },
  });

  // Always call getUser() so expired sessions get refreshed.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;

  if (!user && !isPublicPath(pathname)) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        {
          error: {
            code: "UNAUTHENTICATED",
            message: "Authentication required.",
          },
        },
        { status: 401 },
      );
    }
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    loginUrl.search = "";
    return NextResponse.redirect(loginUrl);
  }

  if (user && AUTH_PAGES.includes(pathname)) {
    const homeUrl = request.nextUrl.clone();
    homeUrl.pathname = "/";
    homeUrl.search = "";
    return NextResponse.redirect(homeUrl);
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except Next.js internals and static assets.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)",
  ],
};
