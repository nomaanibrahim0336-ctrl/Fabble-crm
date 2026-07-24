import * as Sentry from "@sentry/nextjs";

/**
 * Browser-side Sentry init (Next.js auto-loads this file — the
 * `instrumentation-client.ts` convention, distinct from the server/edge
 * `instrumentation.ts` register() hook). Needs the `NEXT_PUBLIC_` prefix
 * since only those env vars are inlined into the client bundle. A DSN is
 * not a secret by design (Sentry's own docs: it's meant to be public,
 * that's how error reports get sent from the browser at all) -- still
 * kept out of committed source and read from env, consistent with how
 * every other config value in this app is handled.
 */
Sentry.init({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  tracesSampleRate: 0.1,
  debug: false,
});

/** Required export for Sentry to instrument client-side route transitions (App Router). */
export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
