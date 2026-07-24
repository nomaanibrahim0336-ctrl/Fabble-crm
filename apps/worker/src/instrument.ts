import * as dotenv from "dotenv";
dotenv.config();

import * as Sentry from "@sentry/node";

/**
 * Real error tracking for the worker (closes the observability gap
 * flagged throughout this session's audits -- previously nothing existed
 * here). MUST be the very first import in src/index.ts, before any other
 * module (including @fabble/shared) -- Sentry's Node SDK instruments
 * other packages via require-hooking, which only works if Sentry.init()
 * runs before those packages are first imported. This is also why dotenv
 * is loaded here rather than relying on any loader flag: local dev has no
 * other env-file mechanism (unlike apps/web, where Next.js loads
 * .env.local automatically) -- production (Railway) sets real env vars
 * directly, so dotenv.config() finding no .env file there is a no-op, not
 * an error.
 */
Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 0.1,
  debug: false,
});
