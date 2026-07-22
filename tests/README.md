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

**Still not covered** (out of scope for this pass -- flagged, not silently
skipped): destructive-confirm follow-through (actual delete/cancel
completion), live courier booking completion, visual/accessibility/
cross-browser testing, and performance/load testing of the deployed app
under real HTTP traffic (this session's earlier load testing exercised the
Postgres/SQL layer directly via `pgbench`, not the Next.js API layer).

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
