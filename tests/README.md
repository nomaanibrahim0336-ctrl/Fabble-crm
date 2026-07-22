# Fabble CRM -- Standalone QA Audit Test Suite

This directory is a self-contained addition produced by a read-only API-to-UI
wiring audit. **Nothing outside `tests/` was modified.** It has its own
`package.json`, its own Playwright config, and reads `BASE_URL` +
credentials entirely from environment variables so the audited app never
needs to change for testing purposes.

See the Wiring Audit Report (delivered alongside this suite) for the full
endpoint-to-UI mapping and the findings that motivated these specific tests.

## Setup

```bash
cd tests
npm install
npx playwright install chromium
cp .env.example .env   # fill in BASE_URL + real TEST_USER_*/TEST_MANAGER_* creds
```

`TEST_USER_*` needs only `view`-level access (read-heavy specs, and doubles
as the "denied" side of the RBAC boundary specs). `TEST_MANAGER_*` needs
manager-level write capabilities (`orders.write`, `inventory.adjust`,
`customers.write`, `inbox.send`, `ads.write`, `automations.edit`). The
optional `TEST_OWNER_*` is only needed for the three owner-only capabilities
(`orders.delete`, `products.delete`, `integrations.manage`) -- see
`packages/shared/src/rbac.ts` for the app's real capability matrix; this
suite does not define its own. `team.manage` has no API route at all (it's
enforced only inside the `/settings/team` Server Component/Server Action),
so it's covered by `tests/e2e/rbac.e2e.spec.ts`'s UI-hiding check instead of
an API contract test.

## Module coverage

| Module | API contract | E2E |
|---|---|---|
| Orders | `api/auth-and-orders.api.spec.ts` | `e2e/orders.e2e.spec.ts` |
| Courier / Shipments (Leopards) | `api/courier.api.spec.ts` | -- |
| Courier / Shipments (PostEx) | `api/postex.api.spec.ts` | -- |
| Inventory | `api/inventory.api.spec.ts` | `e2e/inventory.e2e.spec.ts` |
| Customers | `api/customers.api.spec.ts` | `e2e/customers.e2e.spec.ts` |
| Conversations / Inbox / Canned responses | `api/conversations.api.spec.ts` | `e2e/inbox.e2e.spec.ts` |
| Automations | `api/automations.api.spec.ts` | `e2e/automations.e2e.spec.ts` |
| Ads | `api/ads.api.spec.ts` | `e2e/ads.e2e.spec.ts` |
| WhatsApp templates | `api/wa-templates.api.spec.ts` | -- (covered indirectly via the canned-response/template picker in `inbox.e2e.spec.ts`) |
| Settings / Branding | `api/settings-branding.api.spec.ts` | `e2e/settings-branding.e2e.spec.ts` |
| RBAC boundary (all capabilities) | `api/rbac-boundary.api.spec.ts` | `e2e/rbac.e2e.spec.ts` |
| Webhooks (Leopards/Shopify/WhatsApp) + ManyChat inbound | `api/webhooks.api.spec.ts` | -- (external receivers, no UI) |

**Since the previous pass**, the read-only constraint was explicitly lifted
by the project owner and these gaps were closed with real application code
changes (not just more tests):

- **Canned responses management UI** (`apps/web/src/app/(app)/settings/canned-responses/`)
  -- fixes the confirmed orphaned-endpoint finding (`DELETE /api/canned-responses/[id]`
  had zero UI trigger). New page wired to the existing GET/POST/DELETE
  routes; no route.ts changes were needed. Covered by
  `api/canned-responses.api.spec.ts` and `e2e/canned-responses.e2e.spec.ts`
  (a real create -> verify -> delete cycle, not just dialog-open).
- **`data-testid` attributes** added to the interactive elements this suite
  exercises across Orders, Inventory, Customers, Automations, Ads,
  Branding, and the Inbox composer (whose Send/note buttons were
  previously icon-only with no accessible name at all -- also given
  `aria-label`s as a genuine, if small, accessibility fix). The app still
  has no test-id *convention*; these are additions scoped to what this
  suite touches, not a repo-wide sweep.
- **Destructive-confirm completion** (`e2e/destructive-actions.e2e.spec.ts`)
  -- "Delete order" and "Delete item" are now followed through to
  completion (not just dialog-open) against fixtures the test creates and
  destroys itself via the real API, requiring `TEST_OWNER_*` since both
  `orders.delete` and `products.delete` are owner-only.
- **Cross-browser** -- `e2e-firefox`/`e2e-webkit` Playwright projects added
  (`npm run test:e2e:cross-browser`; run `npx playwright install firefox
  webkit` first).
- **Accessibility** -- `e2e/a11y.e2e.spec.ts` runs an axe-core scan (WCAG
  2 A/AA, critical+serious impact only) across the app's main authenticated
  pages.

**Still not covered**: live courier booking completion (no sandbox
Leopards/PostEx credentials available), and real-HTTP-layer load/performance
testing of the deployed Next.js app. The latter needs a working Supabase
backend (Postgres + PostgREST + GoTrue Auth) for the app to run against;
this session's earlier load testing exercised the Postgres/SQL layer
directly via `pgbench` against a bare local Postgres with stubbed
`auth.uid()`, which is not the same as HTTP traffic hitting real route.ts
handlers. Standing up a local Supabase stack requires Docker, which is not
available in this sandbox (`dockerd` cannot start here). The only real,
reachable Supabase backend is the project's live production instance --
load-testing that carries real cost/rate-limit/data-pollution risk and is
pending an explicit decision from the project owner on scope (skip / small
bounded read-only test / full production load test).

## Running

```bash
npm run test:api    # HTTP contract tests only, no browser -- fast, CI-friendly
npm run test:e2e    # real browser tests against the rendered UI
npm test            # both
```

Unauthenticated contract tests (the `401`-checking specs) run with no setup.
Every authenticated spec is wrapped in `test.skip(!process.env.TEST_*_EMAIL, ...)`
and will report as **skipped**, not failed, if credentials aren't supplied.

## Why role/text selectors instead of `data-testid`

A full-repo grep (`grep -rn "data-testid" apps/web/src`) returned zero
matches -- this app has no test-id convention. Rather than invent one (which
would mean silently proposing an app-code change, against this audit's
read-only constraint), every E2E spec locates real elements the same way a
user would: by label (`getByLabel("Email")`), role + accessible name
(`getByRole("button", { name: "Confirm order" })`), or visible dialog text
(`getByRole("dialog").getByText("Book courier")`) -- all copied verbatim
from the actual component source, not guessed.

## Why some endpoints have no E2E network-call assertion

Several list/detail GET endpoints (`/api/orders`, `/api/customers`,
`/api/shipments`, `/api/me`, `/api/integrations`, `/api/conversations`,
`/api/automations`, and the courier/customer detail routes) have **no
client-side fetch caller** to test in the first place: their pages are React
Server Components that query Supabase directly, server-side, on render
(`createClient` from `@/lib/supabase/server`). This is an intentional
architecture choice, not a bug -- see the Wiring Audit Report. E2E specs for
those pages assert on rendered content instead of a network call; the API
contract specs in `tests/api/` still exercise the endpoints directly over
HTTP, since they remain real, reachable routes even without a UI caller.

## What this suite intentionally does not do

- **No live courier dispatch.** `book-courier` and similar irreversible
  external-side-effect actions are verified up to "the real dialog opens and
  is wired to the right button" -- the suite stops short of submitting,
  since that would create a real shipment with a live courier account in
  whatever environment `BASE_URL` points at.
- **No destructive confirms.** `Delete order` / `Delete item` flows are
  verified up to the confirmation dialog opening, not the delete itself.
- **No fixture seeding.** Specs that need a concrete row (an order, an
  inventory item) discover one at runtime from the live list and `test.skip`
  themselves if none exists in a usable state, rather than fabricating
  data or assuming a seed script has run.
