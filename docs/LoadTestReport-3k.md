# Fabble CRM — Load & Scale Test Report (3,000 users)

**Date:** 2026-06-23
**Branch:** `claude/crm-fable5-stepwise-141zed`

## Purpose

Re-run the same database-layer load test methodology used for the
10,000-user test (`docs/LoadTestReport.md`) at a smaller, 3,000-user
scale, against the **already-fixed** schema (all 30 migrations, including
the F1–F4 fixes), to confirm the fixes hold at a different load size and
to provide a second, independent data point for the same query patterns.

Same constraints apply as the original report: no Docker, no live
Supabase project, so this tests the **database + domain layer**
(real migrations, real query patterns, real concurrency), not the
HTTP/React front door.

## Method

1. Dropped and recreated `fabble_load` from scratch.
2. Applied all **30** real migrations from `supabase/migrations`
   (27 original + the 3 fixes from the F1–F5 remediation work) — **all
   applied cleanly, 0 errors.**
3. Seeded a proportional 3,000-user-scale dataset (30% of the 10k-user
   dataset) through the real signup trigger and real schema.
4. Ran the same real app query patterns and `pgbench` concurrency
   scripts used in the original test, scaled proportionally.

## Dataset seeded

| Table | Rows | Note |
|---|---|---|
| `auth.users` → `profiles` | 3,000 | Real `handle_new_user()` trigger |
| `customers` | 6,050 | 6,000 base + 50 created by the identity-race test below |
| `orders` | 30,000 | |
| `order_items` | 60,000 | |
| `shipments` | 18,750 | |
| `variants` / `inventory_levels` | 600 / 600 | Same product catalog as the 10k test |

## Results

| # | Area | Result |
|---|---|---|
| 1 | Schema migrations | **All 30 applied cleanly, 0 errors** ✅ |
| 2 | Signup trigger at 3k | Correct: exactly 1 owner, 2,999 viewers ✅ |
| 3 | Dashboard date-range query (Q1) | Bitmap Heap Scan, ~2.2ms ✅ |
| 4 | Orders text search (Q2, fixed) | `BitmapOr` over 3 trgm GIN indexes, ~0.14ms — **no seq scan** ✅ |
| 5 | Status-count KPI (Q3) | Index Only Scan, ~0.6ms ✅ |
| 6 | Phone identity lookup (Q4) | Index Scan on partial unique index, ~0.02ms ✅ |
| 7 | Identity-merge race (40 clients / 50 hot phones, RPC path) | **2000/2000 transactions, 0 errors, 4,774 tps, exactly 50 unique customers** ✅ |
| 8 | Inventory oversell guard (30 clients × 10 decrements, stock=100) | **Floored at exactly 0** — 100 succeeded, remaining 200 correctly rejected with `insufficient_stock` (23514), **never negative** ✅ |
| 9 | Read-mix latency (15 concurrent browsing clients) | 2,915 transactions in 15s, **77ms avg latency**, 0 errors ✅ |
| 10 | Connection handling (80 direct connections) | **400/400 processed, 0 errors** — well under the 100-connection ceiling ✅ |

## Comparison to the 10,000-user test

| Finding | At 10k (original/broken) | At 10k (fixed, re-verified) | At 3k (this test) |
|---|---|---|---|
| Identity race | 32/40 clients aborted (23505) | 2000/2000, 0 errors, 8,109 tps | 2000/2000, 0 errors, 4,774 tps |
| Inventory oversell | −200 (silent oversell) | Floors at 0 | Floors at 0 |
| Text search | Seq Scan, ~55ms | Bitmap Index Scan, ~0.2ms | BitmapOr, ~0.14ms |
| Orders-list read mix | 747ms avg @ 50 clients | N/A (estimated count, no full scan) | 77ms avg @ 15 clients |
| Connections | 150 direct → "too many clients already" | N/A (pooler is a deployment concern) | 80 direct → 0 errors (within the 100 cap) |

No new issues surfaced at 3k scale. Every fix verified at 10k continues
to hold at 3k, with proportionally lower latency as expected from the
smaller table sizes.

## Regression check

- All 30 migrations apply cleanly on a fresh database.
- `@fabble/shared` builds clean and 24/24 tests pass.

## Reproducibility

Scripts under `/tmp/loadtest/` (`*_3k.sql`), built from the same real
migrations as the original report; no application code was modified to
run this test.
