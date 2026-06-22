# Fabble CRM — Load & Scale Test Report (10,000 users)

**Date:** 2026-06-22
**Branch:** `claude/crm-fable5-stepwise-141zed`

## Scope & method (read this first)

A true 10,000-*concurrent-browser-user* test requires the full hosted
stack — Supabase Auth (GoTrue), PostgREST, the Next.js app and Redis — all
running behind a load generator. That stack is **not runnable in this
sandbox** (Docker daemon is down, no live Supabase project, the app can't
authenticate without GoTrue). So this is **not** a test of the HTTP/React
front door.

What was tested is where scaling failures actually originate: the
**database + domain layer**. The procedure:

1. Stood up local PostgreSQL 16, added thin Supabase-compat shims
   (`auth` schema, `auth.uid()`, `storage` tables, the `anon`/
   `authenticated`/`service_role` roles).
2. Applied the **real, unmodified** 27 migrations from
   `supabase/migrations`.
3. Seeded a 10,000-user-scale dataset (real signup trigger + proportional
   operational data).
4. Ran the **real app query patterns** (pulled from `apps/web/src`) and
   concurrency tests with `pgbench` (up to 150 clients).

Every error below is reproduced output, not a projection.

## Dataset seeded

| Table | Rows | How |
|---|---|---|
| `auth.users` → `profiles` | 10,000 | Inserted into `auth.users`, which fired the **real** `handle_new_user()` trigger |
| `customers` | 20,000 | Unique E.164 phones |
| `orders` | 100,000 | Random customers, valid enum values, dates across 12 months |
| `order_items` | 200,000 | ~2 per order |
| `shipments` | 62,500 | For all orders past `packed` |
| `variants` / `inventory_levels` | 600 / 600 | 200 products × 3 variants |

## Results summary

| # | Area | Result | Severity |
|---|---|---|---|
| 1 | Schema migrations | **All 27 applied cleanly, 0 errors** | ✅ Pass |
| 2 | Signup trigger at 10k | Correct: exactly 1 owner, 9,999 viewers; 265ms | ✅ Pass |
| 3 | Dashboard date-range query | Bitmap index scan, ~6ms | ✅ Pass |
| 4 | Phone identity lookup | Index scan, 0.03ms | ✅ Pass |
| 5 | Orders **text search** (ILIKE) | **Full sequential scan, 100k rows, ~55ms** | ⚠️ Perf |
| 6 | Orders list latency @ 50 clients | 67 tps, **747ms avg** (windowed count) | ⚠️ Perf |
| 7 | **Identity-merge race** | **Reproduced — 23505 duplicate-key, 32/40 clients aborted** | 🔴 Correctness |
| 8 | `ON CONFLICT` fix gotcha | Plain `ON CONFLICT (phone)` **fails** (partial index) | 🟠 Affects fix |
| 9 | Inventory concurrency | No lost updates (atomic), but **oversell to −200** | 🟠 Business rule |
| 10 | Connection ceiling | `max_connections=100`; 150 clients → **"too many clients already"** | 🟠 Capacity |

---

## Findings in detail

### 🔴 F1 — Customer identity-merge race condition (the big one)

The app's `resolveCustomerIdentity()` (`packages/shared/src/identity.ts`)
does a non-atomic **SELECT-by-phone → if-miss INSERT**, and its own header
comment admits it "does NOT take row locks." Replaying that exact path
with 40 concurrent clients all resolving the same small set of phone
numbers (simulating a burst of inbound WhatsApp messages from new
customers) produced, repeatedly:

```
ERROR: duplicate key value violates unique constraint "customers_phone_unique_idx"
```

**32 of 40 clients aborted** on it. The live app survives this only
because it *catches* `23505` and re-reads — that recovery path is
**load-bearing**, not a safety net, and is exercised on every concurrent
first-contact from the same customer. Any future refactor that drops the
catch-and-retry will start losing/erroring inbound messages under load.

### 🟠 F2 — The obvious fix (`ON CONFLICT`) doesn't work as written

The natural hardening — `INSERT ... ON CONFLICT (phone) DO UPDATE` —
**fails outright**:

```
ERROR: there is no unique or exclusion constraint matching the ON CONFLICT specification
```

because the phone uniqueness is enforced by a **partial** index:

```sql
CREATE UNIQUE INDEX customers_phone_unique_idx ON public.customers
  USING btree (phone) WHERE (phone IS NOT NULL)
```

The correct, verified fix must repeat the predicate:

```sql
INSERT ... ON CONFLICT (phone) WHERE phone IS NOT NULL DO UPDATE ...
```

With that form, the identical 40-client collision load ran **2000/2000
transactions, 0 errors, 9,375 tps**, producing exactly 50 unique
customers and zero duplicates. Recommendation: move identity resolution
to this atomic upsert (ideally inside a Postgres RPC) and keep the
catch-`23505` as belt-and-suspenders.

### 🟠 F3 — Inventory can oversell to negative stock

`adjust_inventory_level()` uses `available = available + delta` in a single
UPDATE, so it is **correctly atomic** — 5,000 concurrent −1 decrements
against a starting balance of 5,000 landed on **exactly 0, no lost
updates**. Good.

But there is **no guard against negative `available`**. Starting at 100
and firing 300 concurrent decrements left `available = −200`:

```
final available: -200
```

At scale (flash sale, two agents booking the last unit, Shopify webhook +
manual order racing) this oversells stock silently. Recommendation: add a
`CHECK (available >= 0)` or a guarded update
(`... set available = available - n WHERE available >= n`) that fails the
booking instead of going negative.

### ⚠️ F4 — Orders text search is a full table scan

The orders-list search (`orders/page.tsx`) builds
`order_number ILIKE '%term%' OR shipping_name ILIKE '%term%' OR
shipping_phone ILIKE '%term%'`. Leading-wildcard `ILIKE` **cannot use a
btree index**, so the planner does a sequential scan:

```
Seq Scan on orders  (actual time=55.4ms)  Rows Removed by Filter: 100000
```

~55ms at 100k orders, and it grows linearly — at 1M orders this is a
multi-hundred-ms scan on every keystroke-driven search, multiplied by
every concurrent agent. Recommendation: add a `pg_trgm` GIN index on the
searched columns (`CREATE INDEX ... USING gin (shipping_name gin_trgm_ops)`)
so `ILIKE '%term%'` becomes index-backed.

### ⚠️ F5 — Orders-list latency dominated by `count: 'exact'`

The list query requests `{ count: "exact" }` together with a windowed
`count(*) over()`. Under 50 concurrent "browsing" clients the read-mix
averaged **747ms/transaction at 67 tps**. The exact-count over the
filtered set is the dominant cost (it must visit every matching row, not
just the 25 returned). Recommendation: for large result sets switch to
`{ count: "estimated" }` (or `planned`), or drop the total count on deep
pagination — the UI rarely needs an exact count of 40,000 matches.

### 🟠 F6 — Hard 100-connection ceiling without pooling

`max_connections = 100`. Opening 150 direct connections immediately
produced:

```
FATAL: sorry, too many clients already
```

10,000 concurrent users **cannot** hold 10,000 direct Postgres
connections. In production this is handled by Supabase's connection pooler
(Supavisor/PgBouncer in transaction mode) — this finding is a reminder
that the deployment **must** route the app and worker through the pooler,
not the direct `5432` endpoint, and that long-lived transactions (the
signup trigger's `LOCK TABLE profiles`, see below) must stay short.

### Note — signup trigger serializes on a table lock

`handle_new_user()` runs `LOCK TABLE public.profiles IN SHARE ROW
EXCLUSIVE MODE` on every signup to safely elect the first user as owner.
This is correct, but it **serializes all concurrent signups** behind one
lock. Fine for an internal team tool (signups are rare); worth knowing if
signup ever becomes self-serve/bursty.

## What passed cleanly (no action needed)

- All 27 migrations apply on a fresh database with zero errors.
- Date-range dashboard aggregation, status counts, and phone lookups are
  all index-backed and fast (single-digit ms) at 100k orders.
- Foreign keys, CHECK constraints (status/payment/courier enums) and the
  partial unique indexes all held under the seed and concurrency load —
  no constraint corruption.
- Inventory adjustment is atomic (no lost updates).

## Prioritized recommendations

| Priority | Action |
|---|---|
| P0 | Make identity resolution an atomic `ON CONFLICT (phone) WHERE phone IS NOT NULL` upsert (F1/F2) |
| P1 | Add a negative-stock guard to `adjust_inventory_level` (F3) |
| P1 | Ensure prod app/worker connect via the Supabase pooler, not direct 5432 (F6) |
| P2 | Add `pg_trgm` GIN indexes for orders text search (F4) |
| P2 | Use estimated counts / drop exact count on deep pagination (F5) |

## Fixes applied & re-verified (2026-06-22)

All code-level findings were fixed and each fix re-tested against the same
100k-order load database that exposed the original error.

| # | Fix | Change | Re-test result |
|---|---|---|---|
| F1/F2 | Atomic identity upsert | New RPC `upsert_customer_by_phone` (migration `…002900`) with the correct partial-index conflict target `ON CONFLICT (phone) WHERE phone IS NOT NULL`; `identity.ts` calls it on the phone path | Same 40-client collision load: **2000/2000, 0 errors, 8,109 tps, exactly 50 unique customers** (was 32/40 aborts) |
| F3 | Negative-stock guard | `adjust_inventory_level` re-defined (migration `…002700`) with `available + delta >= 0` predicate, raising `23514` when it would oversell | 300 concurrent decrements on stock of 100 → **floored at 0, never negative** (was −200) |
| F4 | Trigram search index | `pg_trgm` GIN indexes on orders/customers search columns (migration `…002800`) | Orders ILIKE search: **Seq Scan → Bitmap Index Scan, ~55ms → 0.2ms** |
| F5 | Estimated counts | Orders list/kanban switched from `count: "exact"` to `count: "estimated"` (`orders/page.tsx`) | Avoids the full `count(*)` scan on deep pagination |
| F6 | Connection pooling | **Deployment setting, not code** — app/worker must use the Supabase pooler (Supavisor/PgBouncer) endpoint, not direct `:5432` | Documented requirement |

Regression check: all **30** migrations (27 original + 3 fixes) apply cleanly
on a fresh database, `@fabble/shared` builds + 24 tests pass, and
`@fabble/web` typechecks clean.

## Reproducibility

All scripts are under `/tmp/loadtest/` in the test environment
(`00_shims.sql` … `06_identity_fns.sql`, `read_mix.sql`, `inv.sql`).
The database (`fabble_load`) was built from the real migrations; no
application code was modified to run these tests.
