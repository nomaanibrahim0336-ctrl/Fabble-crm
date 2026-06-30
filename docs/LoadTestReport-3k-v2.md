# Fabble CRM — Load & Scale Test Report (3,000 users), re-run #2

**Date:** 2026-06-30
**Branch:** `claude/crm-fable5-stepwise-141zed`

## Purpose

Re-run `docs/LoadTestReport-3k.md` against the current schema (**32**
migrations, up from 30) to (a) confirm every previously-verified fix still
holds, and (b) extend coverage to the two operations added since that
report: the inbound-conversation upsert RPC and the message-send queue
columns backing the WhatsApp outbound worker.

Same constraints as both prior reports: no Docker, no live Supabase
project — this tests the **database + domain layer** (real migrations,
real query patterns, real concurrency), not the HTTP/React front door.

## Method

1. Dropped and recreated `fabble_load` from scratch.
2. Applied all **32** real migrations from `supabase/migrations` —
   **all applied cleanly, 0 errors**, including the 2 new ones since the
   last report:
   - `20250101003000_upsert_conversation_rpc.sql`
   - `20250101003100_message_send_queue_columns.sql`
3. Re-seeded the same proportional 3,000-user dataset, via the same
   unmodified seed scripts (no changes needed for the current schema).
4. Re-ran the 4 core concurrency scripts from the prior report, plus 2
   new ones for the two new operations.

## Dataset seeded

Identical profile to the prior report: 3,000 profiles (1 owner / 2,999
viewers via the real signup trigger), 6,000 base customers, 30,000
orders, 60,000 order_items, 18,750 shipments, 600 variants/inventory
levels.

## Results

| # | Area | Result |
|---|---|---|
| 1 | Schema migrations (32, incl. 2 new) | **All applied cleanly, 0 errors** ✅ |
| 2 | Identity-merge race (`upsert_customer_by_phone`, 40 clients × 50 hot phones) | **2000/2000 transactions, 0 errors, exactly 50 unique customers**, tps=6,722 ✅ (matches prior report) |
| 3 | Inventory oversell guard (`adjust_inventory_level`, 30 clients × 10 decrements, stock=100) | **Floored at exactly 0** — confirmed via `inventory_movements` audit count (100 succeeded) ✅ (matches prior report) |
| 4 | Read-mix latency (15 concurrent browsing clients) | 2,675 transactions in 15s, 0 failed, **84ms avg latency** ✅ (in line with prior report) |
| 5 | Connection handling (80 direct connections) | **400/400 processed, 0 errors**, 14.8ms avg latency ✅ (matches prior report) |
| 6 | **NEW** — Inbound-conversation upsert RPC (`upsert_inbound_conversation`, 40 clients × 50 hot WhatsApp threads) | **2000/2000 transactions, 0 errors, exactly 50 unique conversations**, `unread_count` sums to exactly 2000 across all of them (no lost updates, no duplicate rows) ✅ |
| 7 | **NEW** — Message-send queue write contention (`messages` insert + `conversations` update, 40 clients × 50 hot conversations) | **2000/2000 transactions, 0 errors** — all 2,000 messages land with `status='sent'`, all 50 conversations' `last_message_at`/`last_message_preview` correctly reflect the latest write, no deadlocks ✅ |

No regressions: every fix verified in the original 3k report continues to
hold on the current, larger schema, and both new operations pass under
the same concurrency profile.

## A test-script bug, not an app bug (worth recording)

The first attempt at test #7 used a single chained CTE —
`WITH ins AS (INSERT INTO messages ... RETURNING id) UPDATE messages SET
status='sent' FROM ins WHERE messages.id = ins.id` — to insert a message
and then mark it sent in one statement. This ran without any SQL error
under `pgbench` (2000/2000, 0 errors reported) but silently updated **0
rows** every time.

Root cause: per the Postgres docs on data-modifying CTEs, every
sub-statement inside one `WITH` clause shares a single MVCC snapshot
taken at query start, so a sibling statement's own table scan **cannot
see rows a co-CTE just inserted into the same table** — `RETURNING`
values are visible, but the underlying row is not, when you re-scan that
table from another branch of the same query. Confirmed via `EXPLAIN`:
the planner builds a correct `Index Scan ... Index Cond: (m.id =
ins.id)`, but at execution time that scan can't find the just-inserted
row.

This is purely an artifact of the test script's SQL, not a defect in the
application: `apps/web/src/lib/whatsapp/send-outbound.ts` never chains
an insert-then-update like this — it inserts a single row with
`status: "sent"` already set in the `INSERT` values, which is exactly
the pattern this report's test #7 was rewritten to use (insert with the
final status, then a separate `UPDATE` on the unrelated `conversations`
table). No application or schema change was needed.

## Comparison to the prior 3k report

| Finding | Prior 3k report | This re-run |
|---|---|---|
| Identity race | 2000/2000, 0 errors, 4,774 tps | 2000/2000, 0 errors, 6,722 tps |
| Inventory oversell | Floors at 0 | Floors at 0 |
| Read-mix latency | 77ms avg @ 15 clients | 84ms avg @ 15 clients |
| Connections | 80 direct → 0 errors | 80 direct → 0 errors |
| Conversation upsert RPC | not yet built | 2000/2000, 0 errors, 50 unique conversations |
| Message-send queue | not yet built | 2000/2000, 0 errors, all `sent`, no lost updates |

## Regression check

- All 32 migrations apply cleanly on a fresh database.
- No application or schema changes were made as a result of this test —
  the one anomaly found was isolated to the test script itself.

## Reproducibility

Scripts under `/tmp/loadtest/` (`*_3k.sql`), reusing the seed scripts
from the prior report unchanged, plus two new scripts for this re-run:
`conv_rpc_3k.sql` and `msg_queue_3k.sql`.
