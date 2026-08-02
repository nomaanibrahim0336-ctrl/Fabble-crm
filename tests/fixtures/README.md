# QA fixtures

Makes the `tests/` suite runnable **without any third-party integration being
connected** — no WhatsApp, no Meta Ads, no live provider credentials.

| File | Purpose |
|---|---|
| `qa-seed.sql` | Provisions QA accounts + the rows four otherwise-skipped specs need. Idempotent. |
| `qa-teardown.sql` | Removes everything the seed and the suite created. Idempotent. |

## Why a seed is needed at all

Two independent problems:

1. **No accounts can be made through the app.** There is no signup or invite
   flow, so QA users must be inserted into `auth.users` + `auth.identities`
   directly. Every field GoTrue checks at login has to be right — see the
   comments in `qa-seed.sql`.

2. **Four specs self-skip without data.** `inbox.e2e.spec.ts` (2) needs a
   WhatsApp conversation inside its open 24-hour window; `ads.e2e.spec.ts` (2)
   needs at least one ad campaign.

## Why this does NOT require the integrations to be connected

- The inbox composer renders on `can(role, 'inbox.send')` — a pure **role**
  check in `inbox/page.tsx`. It never consults `integrations.status`. What it
  additionally needs is only `channel = 'whatsapp'` and a recent
  `last_inbound_at`, both of which the seed supplies.
- Both specs assert on the **outgoing request** (`page.waitForRequest`), not on
  the response, so a disconnected provider does not fail them.

This is also **safer than running fully integrated**: with WhatsApp
disconnected the inbox spec provably cannot deliver a real message to a real
customer. `ads.e2e.spec.ts` opens the budget dialog but deliberately never
submits, so no live Meta call happens either way.

## Usage

```bash
# 1. seed        (Supabase SQL editor, psql, or the Supabase MCP)
\i tests/fixtures/qa-seed.sql

# 2. run
cd tests && npm run test:api && npm run test:e2e

# 3. ALWAYS tear down
\i tests/fixtures/qa-teardown.sql
```

Both scripts print a verification table as their final statement. After
teardown every count must be `0`.

## Safety notes

- Every row is tagged `qa-e2e` / `QA E2E`, and every teardown predicate is
  anchored to those markers, so real data is never matched. Validated on
  2026-08-02: seed → verify → teardown left orders/customers/products
  untouched at 14/14/5.
- The seed creates an **`owner`** account — full privilege on whatever database
  it is pointed at. Do not leave it in place; run the teardown.
- The password in `qa-seed.sql` is a throwaway. Rotate it per run and never
  reuse a real credential.
- `qa-teardown.sql` sets **every** automation rule to `is_active = false`
  (all seeded recipes ship inactive, and `automations.e2e.spec.ts` toggles one
  without restoring it). If you have deliberately activated real rules, edit
  that statement to restore your own baseline instead.
- Prefer a Supabase branch + Vercel preview over production whenever one
  exists — that removes these concerns entirely.
