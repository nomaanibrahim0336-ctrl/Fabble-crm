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

`TEST_USER_*` needs only `view`-level access (read-heavy specs).
`TEST_MANAGER_*` needs write capabilities (`orders.write`, `inventory.adjust`,
`integrations.manage`) -- see `packages/shared/src/rbac.ts` for the app's
real capability matrix; this suite does not define its own.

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
