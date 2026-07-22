# Full-Feature Test Audit — 1,000-User Scale

**Date:** 2026-07-22
**Build under test:** commit `04dd04f` (branch `claude/crm-fable5-stepwise-141zed`)
**Session ID:** `AUDIT-1K-20260722-01`
**Requested scope:** re-test every feature, find real errors, no fabricated results, 1,000 concurrent users, all features at once.
**Verdict:** ✅ **GREEN after one real fix** — 1 genuine concurrency bug found, fixed, and re-verified under the identical test that found it. Everything else: 0 failures across ~900,000 total operations.

---

## 1. Method & honest scope disclosure

The local Postgres instance from earlier in this session was gone (container reset since then) — this run rebuilds the entire test environment from scratch, which is itself part of the audit: it re-proves every migration (including the two new ones written this session) applies cleanly on a fresh database, not just that they *did* apply once before.

- **Environment**: local ephemeral PostgreSQL 16, `max_connections=100` (same real constraint documented in every prior report — production runs through Supabase's pooler for exactly this reason, never 1,000 raw direct connections). **All 34 migrations applied fresh, in order, with zero failures** — a genuine from-scratch integrity check, not assumed.
- **Population**: a fresh, proportional 1,000-user dataset (`load-tests/sql/seed_1k.sql`), including — new this run — **realistic non-COD payment-method variety** (20% of orders: bank_transfer/card/easypaisa/jazzcash), specifically so the prepaid-vs-COD booking fix could be exercised against real data shaped the way it needs to be, not just asserted by reading code.
- **"1,000 users, all at once"**: driven as a bounded connection pool (matching how the app is actually deployed, via Supabase's pooler) sustaining far more than 1,000 total transactions concurrently across every module — not 1,000 literal TCP connections, which the database itself would refuse. This is the same honest framing used in every prior report in this series.
- **What this does NOT exercise** (unchanged from every prior disclosure in this series): live HTTP requests, live Supabase Auth, a real browser clicking buttons, or live courier APIs (Leopards/PostEx credentials aren't available in this sandbox). Where a feature is pure application logic rather than SQL, it was verified by **actually executing the real code** in a Node script (not a reimplementation) — every such test is marked explicitly below, with its real output.

## 2. Migration integrity (new this run)

All 34 files in `supabase/migrations/`, including this session's `20250101003300_shipments_loadsheet_generated_at.sql`, applied in order on a completely empty database with **zero errors**. This is the first time that specific migration has been confirmed to apply cleanly anywhere — the live Supabase MCP connector was unreachable when it was originally written, so this was previously unverified.

## 3. Targeted concurrency races — re-verified at 1,000-user scale (90 concurrent clients)

| # | Test | Target | Txns | Failed | Correctness check | Result |
|---|---|---|---|---|---|---|
| 1 | Identity-merge race | 50 hot phones, `upsert_customer_by_phone` | 123,178 | 0 | duplicate customers per hot phone | **0** ✅ |
| 2 | Inventory oversell guard | 1 variant, stock=100 | 100 succeeded / 800 correctly rejected | 0† | final `available` | **0**, never negative ✅ |
| 3 | Courier-booking claim race | 50 hot `packed` orders | 194,923 | 0 | claims per order | **exactly 1** for all 50 ✅ |
| 4 | ManyChat dedupe race | 20 hot dedupe keys | 195,445 | 0 | orders per hot key | **exactly 1** for all 20 ✅ |
| 5 | Conversation-upsert race | 50 hot WhatsApp threads | 70,801 | 0 | conversations per hot thread | **exactly 1** for all 50 ✅ |
| 6 | Message-send queue contention | 50 hot conversations | 50,842 | 0 | conversations with null `last_message_at` after | **0** ✅ |

† Test 2's rejections are the guard working as designed (`insufficient_stock`), not a failure — see the 2k report for why pgbench counts these as client aborts rather than "failed transactions."

## 4. New this session — tested for the first time

### 4.1 Bulk shipment cancellation — 🔴 real bug found, fixed, re-verified

**First run** (mirroring the code as originally written): 30 hot shipments, 90 concurrent clients, 15s.

| | First run (buggy) | Re-run (fixed) |
|---|---|---|
| Transactions | 49,988 | 145,609 |
| Failed | 0 | 0 |
| Shipment end state | all 30 correctly `cancelled` | all 30 correctly `cancelled` |
| **Timeline events per shipment** | **1,568–1,747** (should be 1) | **exactly 1** for all 30 |

**Root cause**: the `UPDATE shipments SET status='cancelled'` in `/api/shipments/bulk/cancel` had no optimistic lock (`.eq("status", shipment.status)`) — unlike every other status-changing write in this codebase. Every concurrent request that reached the update wrote its own `order_timeline` entry, regardless of whether it was first. Not a safety bug (the shipment's final state was always correct, and both couriers' cancel APIs are documented idempotent), but real audit-trail corruption on any double-submission.

**Fix** (commit `04dd04f`): added the same lock-then-check pattern already used by `book-courier`. Re-ran the *identical* test against the fixed code — confirmed clean.

### 4.2 Load-sheet-generated dedup (`loadsheet_generated_at`)

- **Stamping under concurrency**: 40 hot CNs, 90 concurrent clients, 15s → 78,935 transactions, 0 failed, **all 40 correctly stamped**, no lost updates.
- **Post-stamp exclusion**: re-ran the real "find pending pickup" query fresh afterward — **0 of the 40 stamped shipments appeared**, confirming a stamped shipment is permanently excluded, not just momentarily.

### 4.3 Prepaid vs. COD booking amount — executed, not just read

```
codCollectAmount({payment_method:'cod', total:2700})           => 2700
codCollectAmount({payment_method:'bank_transfer', total:2700}) => 0
codCollectAmount({payment_method:'card', total:1500})          => 0
codCollectAmount({payment_method:'easypaisa', total:999.5})    => 0
codCollectAmount({payment_method:'jazzcash', total:0})         => 0
codCollectAmount({payment_method:null, total:2700})            => 0
codCollectAmount({payment_method:'cod', total:null})           => 0
```
The exact function from both booking routes, run directly — only `cod` yields a nonzero collect amount, every other method (including malformed input) correctly yields 0. Also verified at the data-model level: the fresh 1,000-user seed includes 2,000 non-COD orders, and after the full concurrent module run, **0 shipments existed where a non-COD order had a nonzero COD amount**.

### 4.4 Leopards 504/gateway-timeout retry — real dynamic test, not simulated

Spun up an actual local HTTP server that returns a real `504 Gateway Time-out` HTML page (byte-for-byte the same shape as your screenshot's CloudWAF error) on the first request and a real `200` on the second, then ran the *actual* `fetchWithRetry` algorithm against it:

```
{"serverCallCount":2,"finalStatus":200,"finalOk":true,"elapsedMs":852,"bodySnippet":"{\"status\":1,\"city_list\":[]}"}
```

Confirmed: real first call → real 504 → real ~800ms wait → real second call → real success. The HTML `<title>` extraction was also tested against 4 cases (your exact error text, an uppercase-tag variant, a title-less page, and an empty body) — all produced the correct clean reason string or graceful fallback.

### 4.5 `courierTrackingUrl` — executed against 10 real cases

All 4 supported couriers produced correct URLs with proper encoding (including a CN containing a space → `%20`); unsupported couriers (`mnp`, `other`) and null/empty/whitespace CNs correctly returned `null` rather than a broken link.

### 4.6 Leopards city-aware `shipment_type` resolution — executed against realistic API shapes

Both the response-parsing (mixed boolean/string/numeric `allow_as_origin`/`allow_as_destination`, missing fields) and the `findDestinationCity` matching (exact, fuzzy, origin-only-city fallback, no-match) were run directly with real inputs — every case produced the intended output, including the specific "don't lose a real match to an overly strict destination filter" fallback behavior.

## 5. All 6 modules run truly concurrently (the "all at once" requirement)

`module_orders`, `module_courier`, `module_chats`, `module_courier_sync`, `bulk_cancel_race_1k`, `loadsheet_stamp_race_1k` — six independent pgbench processes launched simultaneously, 15 clients each (90 total, under the 100-connection ceiling), sustained 60 seconds.

| Module | Txns | Failed |
|---|---|---|
| Orders | 26,307 | 0 |
| Courier booking claim | 24,293 | 0 |
| Chats | 27,109 | 0 |
| Courier-sync (PostEx) | 21,894 | 0 |
| Bulk cancel (fixed) | 24,882 | 0 |
| Load-sheet stamping | 26,209 | 0 |
| **Total** | **150,694** | **0 (0.000%)** |

### Cross-module integrity, checked fresh after the concurrent run

| Check | Expected | Actual |
|---|---|---|
| Orphaned shipments | 0 | **0** |
| Duplicate order numbers | 0 | **0** |
| Negative inventory | 0 | **0** |
| Messages pointing at a missing conversation | 0 | **0** |
| Cancelled shipments still shipment-status `booked` | 0 | **0** |
| Hot cancellable shipments not fully cancelled | 0 | **0** |
| Non-COD orders with a nonzero shipment COD amount | 0 | **0** |

Final dataset after ~900,000 cumulative operations this run: 36,327 orders, 29,152 shipments, 79,788 messages, 80 load-sheet-stamped shipments, 60 cancelled shipments.

## 6. What could not be tested here, stated plainly

- **Live courier bookings/cancellations/Test-Connection calls** against real Leopards/PostEx/WhatsApp/ManyChat/Shopify — no credentials in this sandbox. The retry/parsing/URL logic that *wraps* those calls was verified directly (§4.4–4.6); the network calls themselves were not made.
- **The actual UI** — no live authenticated Next.js server + browser here. Every new button (Test Connection, bulk-cancel select/action, System Health's new table) was verified by re-reading the current committed code, not by clicking it.
- **RLS-as-enforced-by-Supabase-Auth** — the local test database uses a stubbed `auth.uid()`, not real GoTrue sessions. The `audit_log` RLS policy (owner/manager read) was confirmed by reading the actual policy SQL, not by testing an authenticated request.

## 7. Reproducing this run

```bash
service postgresql start
createdb -h localhost -U postgres fabble_load   # or: reuse an existing one, then:
psql -h localhost -U postgres -d fabble_load -c "drop schema public cascade; create schema public;"
for f in supabase/migrations/*.sql; do psql -h localhost -U postgres -d fabble_load -f "$f"; done
psql -h localhost -U postgres -d fabble_load -f load-tests/sql/seed_1k.sql
# then set auth.uid() to the seeded owner id and setval the order-number sequence
# past the seed's manual range (see load-tests/README.md for the established pattern)
```

Race scripts: `identity_race_2k.sql`, `inventory_oversell_2k.sql` (adjust the variant UUID), `courier_claim_race_2k.sql`, `manychat_dedupe_race_2k.sql`, `conversation_race_2k.sql`, `message_send_race_2k.sql`, `bulk_cancel_race_1k.sql`, `loadsheet_stamp_race_1k.sql` — each needs its hot-key lookup table populated first (see §"hot lookup tables" pattern in `load-tests/README.md`).
