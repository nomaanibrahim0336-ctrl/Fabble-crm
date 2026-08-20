# Accounting & P&L — QA Suite

Executable validation of the E-Commerce Accounting & P&L module against the
master QA specification (7 test cases + bug checklist).

## Run it

```bash
supabase/tests/accounting/run.sh
```

The runner spins up a throwaway PostgreSQL 16 cluster, applies the
accounting-relevant migrations plus a thin bootstrap that stubs the
Supabase-only helpers (`auth.uid()`, RLS helpers, roles), loads the master test
data, and executes every test case as a hard assertion. A failed assertion
aborts with a non-zero exit code. Postgres refuses to run as root, so when run
as root the script drops privileges to an unprivileged user (`pgtest` by
default; override with `PGRUN_USER`).

Last run (2026-08-20): **all assertions green across 10 test cases**.

Note: between the 24/24 run recorded here previously and that one, the suite
was silently broken — `00_bootstrap.sql`'s `shipments` stub had drifted behind
`pl_suite.sql` (missing `status`/`delivered_at`/`courier`, which the
revenue-on-delivery rewrite made load-bearing), so it aborted at TEST 2 and
only 3 assertions ever ran. Because a green *first* few assertions still exit
non-zero on abort, CI would have caught it — nothing runs this suite in CI.
If you wire it up anywhere, assert on the final `ALL ASSERTIONS PASSED` line.

## What each test asserts

| # | Test case | Assertions |
|---|-----------|-----------|
| 1 | Weighted Average Cost | Purchase 50 @ \$18 on top of 100 @ \$15 → `avg_cost = 16.00`, on-hand `150` |
| 2 | Delivered order | COGS unit cost stamped at WAC (`16.00`); tax (`40`) excluded from revenue |
| 3 | Failed delivery | Failed order = \$0 revenue; forward \$15 in logistics, reverse+restock \$12 in failed bucket, never merged (\$27 separated) |
| 4 | Return & refund | `process_return` restocks 5 units (200→205), sets `refund_amount=180`, revenue nets to 0, returned units excluded from COGS, `avg_cost` unchanged |
| 5 | Marketing / overheads | Marketing total \$450; fixed overheads \$6,600 |
| 6 | Month boundary | Jan 31 **delivery** excluded, Feb 1 **delivery** included in the February report |
| 7 | Empty month | All figures 0, no division-by-zero on margins |
| 8 | Return, refund unset | A `returned` order with `refund_amount=0` (the real production return path) still nets to \$0 revenue; subtotal stays in gross sales; excluded from COGS |
| 9 | WAC via production path | `adjust_inventory_level(reason='purchase', unit_cost)` moves `avg_cost` (10@20 + 10@30 → 25.00); a non-purchase `correction` movement does not |

### February P&L rollup verified

```
Gross sales       811.00
Discounts        (70.00)
Refunds         (180.00)
Net revenue       561.00
COGS             (160.00)
Gross profit      401.00
Marketing         450.00   Logistics 25.00   PPS 10.00
Failed delivery    12.00   Commissions 15.00  Fixed OH 6,600.00
Order count            2
```

## Bugs found and fixed (migration `20260731020000_accounting_v2_fixes.sql`)

1. **Weighted Average Cost was entirely missing** (spec Function A) — added
   `variants.avg_cost` and a purchase trigger that recomputes it.
2. **COGS used the static `variants.cost`, not cost-at-time-of-sale** (Function
   C) — added `order_items.unit_cost` snapshot, stamped by a `BEFORE INSERT`
   trigger from the variant's WAC.
3. **`failed_attempt` orders leaked into revenue and COGS** — the v2 functions
   excluded a phantom `'deleted'` status and forgot `failed_attempt`. Failed
   orders now produce \$0 revenue and \$0 COGS.
4. **Returned orders were excluded wholesale**, silently breaking partial
   refunds. Revenue now nets `subtotal − discount − refund_amount`, so partial
   refunds are correct; returned/refunded units are excluded from COGS.
5. **No return/restock path** (Function F) — added `process_return()` which sets
   the refund, flips status, and restocks each line at its original cost without
   disturbing WAC.
6. **`pl_net_revenue` counted returned orders as full revenue** unless
   `refund_amount` was set — but the production return path flips status without
   setting it. Returned/refunded orders now contribute \$0 by status, while
   partial refunds on still-delivered orders net correctly via `refund_amount`.
7. **WAC had no production input** — the inventory-adjust RPC carried no unit
   cost and the reasons list had no `purchase`. Added a `purchase` reason and
   threaded `unit_cost` through `adjust_inventory_level` (the existing atomic,
   race-safe path) and the `/api/inventory/adjust` route + inventory UI, so
   recording a stock-in purchase builds `avg_cost` → WAC-based COGS in the P&L.

Verified out of scope (spec Section 2) and intentionally absent: balance sheet,
cash flow, AR aging, multi-currency, bank reconciliation, VAT filing, FIFO/LIFO,
purchase-order workflows, budgeting.
