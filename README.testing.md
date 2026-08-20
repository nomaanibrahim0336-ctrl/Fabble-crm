# Fabble CRM — Testing Guide

Consolidated reference for every layer of testing in this repo: what exists,
how to run it locally, how it's wired into CI, and what's still out of
reach in this environment. Companion to `docs/SoftwareQA.md` (the
higher-level QA principles doc) and `tests/README.md` (the standalone
black-box suite's own detailed reference).

## The four layers

| Layer | Location | Runner | What it covers |
|---|---|---|---|
| **Unit — `packages/shared`** | `packages/shared/test/*.test.mjs` | `node --test` (against compiled `dist/`) | `phone.ts`, `crypto.ts` round-trips |
| **Unit — `packages/couriers`** | `packages/couriers/src/**/*.test.ts` | Vitest | `leopards.ts` (real response parsing, retry/backoff, HTML-error extraction), `http.ts` (timeout + circuit breaker), `booking.ts` (booking dispatcher) |
| **Unit — `apps/web`** | `apps/web/src/**/*.test.ts` | Vitest | `lib/api-auth.ts` (full RBAC matrix), `app/api/orders/route.ts` (validation + happy path), `app/api/webhooks/leopards/route.ts` (store-then-queue receiver) |
| **Unit — `apps/worker`** | `apps/worker/src/**/*.test.ts` | Vitest | `handlers/automations/actions.ts` (every action type), `handlers/leopards/index.ts` (webhook reconciliation), `handlers/courier-tracking-poll.ts` (Leopards + PostEx auto-poll) |
| **Black-box — `tests/`** | `tests/api/*.api.spec.ts`, `tests/e2e/*.e2e.spec.ts` | Playwright | HTTP contract + browser E2E against a real running instance — see `tests/README.md` |

## Running everything locally

```bash
# Layers 1-4: unit tests (no external services needed, no live app required)
npm run build --workspace=@fabble/shared     # web/worker/couriers consume its compiled dist/
npm run build --workspace=@fabble/couriers   # web/worker consume its compiled dist/
npm test                                      # runs shared -> couriers -> web -> worker unit tests in sequence

# Layer 5: black-box suite (needs a REAL running instance -- see tests/README.md)
cd tests
npm install
npx playwright install chromium
cp .env.example .env   # fill in BASE_URL + real credentials
npm run test:api
npm run test:e2e
```

## What changed to make unit testing possible

- Added `vitest` + a `vitest.config.ts` to both `apps/web` and `apps/worker`, and a `test` script to each `package.json`. Root `npm test` now chains `@fabble/shared` → `@fabble/web` → `@fabble/worker`.
- **Real bug caught and fixed while wiring this up**: the worker's test file uses a top-level `await import(...)` (needed to register `vi.mock()` calls before the module under test loads). The worker's production `tsconfig.json` compiles with `module: "CommonJS"`, which doesn't support top-level `await` — so `npm run build --workspace=@fabble/worker` broke the moment a `.test.ts` file existed under `src/`. Fixed by excluding `src/**/*.test.ts` from that tsconfig (`apps/worker/tsconfig.json`), which is standard practice — test files were never meant to ship in `dist/` anyway. Verified afterward that both `npm run build` and `npm run typecheck` are clean for the worker, and that `npm run typecheck`/`npm run build` (full `next build`) are also clean for web with its test files included (its tsconfig already targets `esnext`, which supports top-level `await`, so no equivalent exclusion was needed there — confirmed by actually running a full production build, not assumed).
- All new unit tests were actually executed, not just written. That first run was 89 web + 14 worker + the pre-existing 35 shared = 138 passing. **As of 2026-08-20 the suites have grown to 156 web + 67 worker + 103 shared + 50 couriers = 376 passing tests, `0 failed`** (re-measured by running each workspace, not incremented on paper — re-measure rather than trusting this line, it drifts).

## Testcontainers / integration-test substitution (honest limitation)

The original plan called for `testcontainers`-backed integration tests (real Redis + Postgres in Docker) for the BullMQ job handlers. **This sandbox cannot run Docker** — `dockerd` refuses to start here (confirmed, not assumed: `service docker start` fails with a permission error trying to set ulimits, consistent with nested-container restrictions). Two consequences:

1. The worker unit tests (`handlers/automations/actions.test.ts`) use a lightweight in-process mock of the Supabase query-builder shape instead of a real Postgres connection. This verifies the handler's *logic* (which action does what, in what order, with what payload) but not real SQL execution, RLS policies, or actual BullMQ job lifecycle/retry behavior.
2. True integration tests (real Redis, real Postgres with migrations applied, real BullMQ queue processing) are **not implemented in this pass**. If Docker becomes available in a future environment (or this repo is worked on outside this sandbox), the next step is exactly what the original plan specified: `testcontainers` for Redis + Postgres, migrations applied before each suite, and real job enqueue → process → assert-on-database-state tests for `sync-jobs`, `meta` insights sync, and the automations engine's `wait`/resume flow.

## CI (`.github/workflows/ci.yml`)

- **`ci` job** (always runs): install → lint (now includes `eslint-plugin-security`) → typecheck → build → `npm test` (all three unit-test layers) → `npm audit --audit-level=high` (informational, `continue-on-error: true` — see below).
- **`qa-suite` job** (conditional): runs the `tests/` Playwright suite (API contract + E2E, Chromium) against `QA_BASE_URL` if that repository variable/secret is set, along with `QA_TEST_USER_*`/`QA_TEST_MANAGER_*`/`QA_TEST_OWNER_*` credential secrets (mirroring `tests/.env.example`). **Not configured with real secrets in this pass** — there is no preview/staging deployment wired to this repo from this sandbox. The job is written to no-op cleanly (via `if:`) rather than fail CI on infrastructure this workflow doesn't provision, so adding those secrets later is the only step needed to turn it on.
- Playwright's Chromium browser and `tests/node_modules` are cached between runs.

## Security scanning (Phase 5)

- **`npm audit --audit-level=high`** — added as a CI step, `continue-on-error: true`. This repo has **pre-existing** dependency vulnerabilities (`npm audit` reports several moderate/high/critical at the time of writing) that were not introduced by this pass and are not silently force-fixed here — `npm audit fix --force` can introduce breaking major-version bumps that need their own testing pass, which is out of scope for a testing-infrastructure change. Triage that list separately and deliberately.
- **`eslint-plugin-security`** — added to the root `.eslintrc.json` (`plugin:security/recommended-legacy`). Surfaced ~74 `security/detect-object-injection` warnings across the existing codebase. This is a well-known **high-false-positive** rule (it flags essentially any `obj[key]` indexing, including plenty of cases TypeScript's type system already makes safe, e.g. `Record<Role, Capability[]>[role]`). Left as warnings (not errors) deliberately — turning this into a hard CI gate would require a real per-site review of all ~74 sites first, which is a separate, larger effort than wiring up the scanner itself. `npm run lint` still exits `0`.
- **Secret scanning** (`secretlint`/`trufflehog`/`gitleaks`) — **not added**. The common GitHub Actions for this either require a paid license for private-repo use (`gitleaks-action` v2+) or need a config decision (allowed patterns, historical-scan scope) that's a real judgment call for whoever owns this repo's GitHub org, not something to silently commit from here.

## Still not done (stated plainly, matching the original plan's phases)

| Plan phase | Status |
|---|---|
| Phase 1 — unit tests for web/worker | **Done** for the 5 modules named in the plan (`api-auth`, one courier adapter + the dispatcher, one worker handler set, the orders CRUD route) |
| Phase 2 — testcontainers integration tests | **Blocked** — no Docker in this sandbox; substituted with in-process mocks (see above) |
| Phase 3 — CI integration | **Done** for unit tests; `tests/` Playwright suite wired but inactive pending real `QA_BASE_URL`/credential secrets |
| Phase 4 — load/performance (real HTTP) | **Paused** — pending an explicit decision on how far to push testing against the live production Supabase project (no local Supabase stack is available without Docker) |
| Phase 5 — security scanning | **Partially done** — `npm audit` + `eslint-plugin-security` wired; secret scanning deliberately not added (licensing/config judgment call) |
| Phase 6 — live courier sandbox tests | **Blocked** — no sandbox credentials for Leopards/PostEx/TCS/Trax are available |

## Error-fixing notes from actually running this suite

Two real issues were found and fixed by actually executing the tests, not just writing them:

1. A test in `leopards.test.ts` reused the same mocked `Response` object across two `fetch()` calls — `Response.text()` can only be read once, so the second call threw `Body is unusable: Body has already been read`. Fixed by using `mockImplementation` to construct a fresh `Response` per call.
2. The worker-tsconfig/top-level-`await` build break described above.

Both were caught by the same discipline this whole session has followed: run the real command, read the real output, fix the real cause — never assert a test suite "should" pass without executing it.
