# Fabble CRM — Software Quality Assurance

What actually guards correctness and safety in this codebase today, and
what doesn't yet. Honest state, not an idealized QA plan. Companion to
[`SoftwareConstruction.md`](./SoftwareConstruction.md) (build/test
tooling) and [`SoftwarePrinciples.md`](./SoftwarePrinciples.md) (RBAC
layers).

## Quality gates that exist today

| Gate | Mechanism | Catches |
|---|---|---|
| Type safety | `tsc --noEmit` with `strict: true`, `noUncheckedIndexedAccess`, `noFallthroughCasesInSwitch` (`tsconfig.base.json`) | Null/undefined misuse, unchecked array access, missing switch cases |
| Input validation | `zod` schemas on request bodies (11 API routes use `z.object(...)` today, e.g. `settings/branding`, `integrations/[provider]/connect`, `webhooks/leopards`) | Malformed/malicious request payloads rejected before touching domain logic |
| Authorization | `requireRole(capability)` — the second of 3 RBAC layers (see `SoftwarePrinciples.md`) | A role attempting an action `CAPABILITY_MATRIX` doesn't grant it |
| Data-layer authorization | Supabase RLS policies (`20250101001000_rls_policies.sql`) | Authorization bypass even if the API layer has a bug, or a query runs directly against the DB |
| Webhook authenticity | Provider signature verification — Shopify (`X-Shopify-Hmac-Sha256`), WhatsApp, Leopards — before any payload is trusted | Forged/replayed webhook calls from non-providers |
| Webhook idempotency | `webhook_events` unique `(provider, external_id)` + `ON CONFLICT DO NOTHING`, plus job-level dedup via `jobId = webhook_events.id` | Duplicate processing from provider retries (Shopify retries failed webhooks up to 19 times) |
| Unit tests | `node --test` in `packages/shared` against compiled output — `phone.test.mjs`, `crypto.test.mjs` | Phone-normalization edge cases, encrypt/decrypt round-trip correctness |
| Lint | `next lint` (`apps/web` only) | Next.js/React anti-patterns |

## Consistency conventions that double as QA

- **Uniform error shape** — every API error is
  `{ error: { code, message } }` (`apiError()` in `lib/api-auth.ts`).
  Callers and the UI handle one shape, not N ad hoc ones.
- **One identity-merge code path** — all customer-identity writes go
  through `resolveCustomerIdentity()`, so there's exactly one place a
  duplicate-customer bug could exist, not one per channel.
- **PII handling discipline** — the Shopify webhook handler's own header
  comment states the rule explicitly: *"Never log payload contents here —
  order/customer payloads contain phone numbers (spec 9.5)."* Raw
  payloads are persisted to `webhook_events.payload` (a controlled,
  RLS-protected table) rather than written to application logs.
- **Credentials never touch business logic directly** — only
  `crypto.ts` reads/writes `integrations.credentials_encrypted`; a code
  reviewer checking for plaintext-secret bugs has exactly one file to
  audit, not every integration adapter.
- **Append-only ledgers as a forensic safety net** — `audit_log`,
  `order_timeline`, `inventory_movements`, `automation_runs` make state
  *changes* reconstructable after the fact, which is itself a QA property:
  a bug's blast radius can be diagnosed from history instead of guessed.

## How features have actually been verified (this project's working method)

There is no Jest/Vitest/Playwright suite committed to the repo, so
feature verification has relied on running the **real** dev server and
driving the **real** changed components with a headless browser —
not unit-testing logic in isolation:

1. Start `apps/web`'s dev server with valid (or, in a sandbox without a
   live backend, dummy non-empty) Supabase env vars.
2. Drive the actual page/component with Playwright — click controls,
   assert on rendered output and URL state, screenshot the result.
3. Any temporary test scaffolding (mock-data harness routes, middleware
   allowlist edits) is fully reverted/deleted before committing — verified
   via `git status`/`git diff --stat` showing only the intended production
   files in the final diff.

This caught a real timing bug during the dashboard granularity work: a
middleware auth-refresh call against a fake Supabase URL took ~7s to
time out, making clicks look like no-ops when checked too early — found
by measuring the actual network call (`curl -w "%{time_total}"`), not by
assuming the feature was broken.

## Known QA gaps (stated plainly)

- **No automated tests for `apps/web` or `apps/worker`** — only
  `packages/shared`'s two test files exist. Every page, API route, and
  worker handler in the two apps is currently verified manually or not at
  all.
- **No CI** — `.github/workflows` doesn't exist, so typecheck/lint aren't
  gated on push or PR; a broken build can be merged.
- **No load/concurrency testing** — `identity.ts`'s own header comment
  flags this directly: it recovers from phone unique-index races (Postgres
  error `23505`) by re-reading, but does **not** take row locks; full
  `SELECT ... FOR UPDATE` locking is documented as a known future
  improvement, not yet implemented.
- **No seeded database in most environments** — `supabase/seed.sql`
  exists but isn't wired into any automated setup step, so "does this
  look right with real data" requires manually provisioning a Supabase
  project first.
- **No dedicated security review process** (e.g. dependency scanning,
  SAST) beyond TypeScript's type checker and manual code review.

## If adding real test coverage, start here

1. **`apps/web/src/app/api/**`** — route handlers are the highest-value
   target: each one already has a single `requireRole()` call and a zod
   schema (where present) to assert against, making them straightforward
   to unit-test with a mocked Supabase client (`SupabaseLikeClient`'s
   narrow structural interface makes this cheap — see `SolidPrinciples.md`).
2. **`packages/shared`'s remaining untested modules** — `identity.ts`,
   `orders.ts`, `inventory.ts`, `shipments.ts` have no tests yet, despite
   being the most reused/highest-blast-radius code in the repo.
3. **Webhook signature verification** — a forged-signature test per
   provider (expect 401 + `signature_valid=false`) would directly test
   the security boundary described above.
