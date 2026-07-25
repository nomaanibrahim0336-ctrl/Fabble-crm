/**
 * Structured logging (spec: this session's foundation audit -- "no APM,
 * unstructured console.log/error everywhere, no trace IDs"). A minimal,
 * dependency-free JSON logger rather than a `pino` wrapper: several
 * call sites already produced ad-hoc `console.error(JSON.stringify({at,
 * level, message, ...}))` shapes (rate-limit.ts, the worker's sync-jobs
 * dispatcher) -- this formalizes that convention into one shared function
 * instead of every call site hand-rolling its own JSON.stringify, and adds
 * a request/trace id helper so a single operation's log lines can be
 * correlated. No Node-specific APIs, so it's safe to import from either
 * app's route handlers or `apps/worker`.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogContext {
  [key: string]: unknown;
}

/**
 * Emits one structured JSON line via the matching `console` method (so log
 * levels are still filterable/colored by whatever log drain ingests
 * stdout/stderr). `at` is a short dot-path identifying the subsystem
 * (e.g. "worker.webhook-ingest", "api.rate-limit") -- grep-friendly and
 * consistent with the shape already used across the codebase.
 */
export function log(level: LogLevel, at: string, message: string, context?: LogContext): void {
  const line = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    at,
    message,
    ...context,
  });
  const fn = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
  fn(line);
}

/**
 * Binds a subsystem's `at` path once and returns a `log` for it, so call
 * sites read `log("warn", "message", { ... })` without repeating the path.
 *
 * This exists because several modules had each hand-rolled their own local
 * `log` with a hardcoded `at` and a `(level, message, fields)` signature.
 * Those duplicates emitted a subtly different line from this module's --
 * notably with no `timestamp` -- so the system produced two incompatible
 * log schemas. Binding the path here gives those modules the ergonomics
 * they wanted without a second implementation of the formatting.
 */
export function createLogger(at: string) {
  return (level: LogLevel, message: string, context?: LogContext): void => log(level, at, message, context);
}

/**
 * Short, URL-safe, non-cryptographic id for correlating log lines within
 * one request/job (a `requestId`/`traceId` passed through `context`).
 * Not a security token -- collision resistance and unpredictability don't
 * matter here, only that concurrent operations get visibly distinct ids.
 */
export function createTraceId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
