import { withSentryConfig } from "@sentry/nextjs";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Monorepo web app root for Vercel production builds.
  transpilePackages: ["@fabble/shared"],
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "cdn.shopify.com" },
      { protocol: "https", hostname: "*.myshopify.com" },
    ],
  },
  env: {
    // Mirror server-side Supabase/Sentry vars to the NEXT_PUBLIC_ names the
    // browser client (src/lib/supabase/client.ts, instrumentation-client.ts)
    // reads, so a single .env works.
    NEXT_PUBLIC_SUPABASE_URL:
      process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL ?? "",
    NEXT_PUBLIC_SUPABASE_ANON_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
      process.env.SUPABASE_ANON_KEY ??
      "",
    NEXT_PUBLIC_SENTRY_DSN:
      process.env.NEXT_PUBLIC_SENTRY_DSN ?? process.env.SENTRY_DSN ?? "",
  },
};

// Source-map upload (for readable stack traces in the Sentry dashboard)
// only activates if SENTRY_AUTH_TOKEN/SENTRY_ORG/SENTRY_PROJECT are set --
// none of which this app has yet. Without them the plugin no-ops that step
// with a warning rather than failing the build, so this is safe to leave
// wired now and "just work" the moment those are added later.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: true,
  webpack: { treeshake: { removeDebugLogging: true } },
});
