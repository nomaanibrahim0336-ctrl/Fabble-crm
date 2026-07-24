import * as Sentry from "@sentry/nextjs";

/**
 * Next.js instrumentation hook (stable since 14.x) — runs once per server
 * process/edge isolate at startup, before any request is handled. Split by
 * `NEXT_RUNTIME` because the Node.js and Edge runtimes need separate Sentry
 * SDK entry points (the Edge runtime, used by middleware.ts, has no Node
 * APIs available).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    Sentry.init({
      dsn: process.env.SENTRY_DSN ?? process.env.NEXT_PUBLIC_SENTRY_DSN,
      tracesSampleRate: 0.1,
      // Don't fail silently if this is ever misconfigured in production,
      // but stay quiet in normal operation.
      debug: false,
    });
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    Sentry.init({
      dsn: process.env.SENTRY_DSN ?? process.env.NEXT_PUBLIC_SENTRY_DSN,
      tracesSampleRate: 0.1,
      debug: false,
    });
  }
}

/**
 * Captures errors from nested React Server Components -- Next.js's
 * dedicated hook for this (distinct from the try/catch-based errors
 * already visible to route handlers). See
 * https://nextjs.org/docs/app/building-your-application/configuring/instrumentation#reporting-errors
 */
export const onRequestError = Sentry.captureRequestError;
