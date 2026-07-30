# Order Fulfillment Automation — 2,000-Order Scale Test Report

**Feature under test:** Order Fulfillment Automation (`apps/worker/src/handlers/fulfillment-automation/`)
**Branch:** `claude/crm-fable5-stepwise-141zed`
**Verdict:** GREEN — 0 failed assertions, 0 stuck states, 0 duplicate sends, 1 real production-scale bug found and fixed mid-run.

---

## 1. Scope & honest disclosure

This sandbox has no Docker, no hosted Supabase, no live WhatsApp Graph API,
and no live Leopards/PostEx courier API — so "2,000 real customers tapping
WhatsApp buttons" cannot be run literally. What **was** run:

- The **real** engine + sweep code (`engine.ts`, `sweep.ts`, `state.ts`,
  `messaging.ts`, `config.ts`) unchanged, imported and driven directly.
- A faithful in-memory Supabase harness (`scale.test.ts:InMemoryDB` +
  `Builder`) implementing exactly the query-builder shape the engine calls
  (`from/select/eq/in/lt/gte/is/insert/update/order/limit/maybeSingle/single/returns/then`),
  backed by plain arrays. The same unique constraint on `order_fulfillment_state.order_id`
  is enforced.
- A proportional order population: 2,000 orders, each with its own customer
  and phone; 33% carry a `shopify_order_id` for the Shopify tag-back path.
- Concurrent execution: startVerification and reply handling run through a
  bounded-pool runner (`runInBatches`, concurrency 32-64) so ordering and
  interleaving are non-deterministic across passes.
- 20-pass fixpoint-detecting sweep runner (`runSweepUntilStable`) so the
  test simulates as many cron ticks as needed to drain the batch-capped
  sweep, and fails hard if the state machine cannot reach a fixpoint.

This is a correctness-under-scale test, not a wall-clock benchmark. Scale
matters because the sweep has a `SWEEP_BATCH_LIMIT = 500` cap, and the
interesting concurrency lives in the TS state machine (not raw SQL) — so
running it at 4× the batch limit is what exposes ordering / starvation
bugs, and that is exactly what this test found.

---

## 2. Run

| Field | Value |
| ----- | ----- |
| Population | 2,000 orders, 2,000 customers |
| Wall-clock | ~2.3 s |
| Total state rows | 2,000 (matches order count — idempotency confirmed) |
| Total events logged | 15,900 |
| Total WhatsApp sends queued | 4,900 |
| Terminal `blocked` rows | 100 (matches forced-failure count) |
| Sweep passes needed to reach fixpoint (worst phase) | 5 |
| Assertions | 20+ across 9 phases, all passing |

---

## 3. Nine-phase scenario, each with an invariant assertion

1. **Concurrent verification start (2,000 orders).** Every order gets exactly one state row (`awaiting_reply`) and exactly one ask sent. No dup rows despite the concurrent bounded-pool run. ✓
2. **Mixed reply distribution:** 60% YES / 25% NO / 15% no-reply.
   - YES → advances to `packing_authorization`, exactly one packing ask sent per order.
   - NO → moves to `on_hold_reconsideration`, **zero** WhatsApp sends (spec: silent hold).
   - No-reply → stays in `awaiting_reply` untouched. ✓
3. **Master switch OFF.** Sweep runs, freezes every in-flight row while remembering each row's exact wait (`frozen_from_status`). Zero WhatsApp sends during freeze. ✓
4. **Master switch ON.** Sweep resumes every frozen row, restoring the exact wait — **not** re-entering the stage — **zero re-sends**. This is the direct regression pin for one of the bugs fixed earlier in this session. ✓
5. **Fast-forward 25 h.** Aging `awaiting_since` timestamps back 25 h + 1 min. Sweep sends exactly one 24 h reminder per YES-order and exactly one reconsideration message per NO-order (`yesCount + noCount` = 1,700 sends). Every row is stamped so a subsequent sweep will not re-send. ✓
6. **Idempotent sweep re-run.** Immediately re-running the sweep sends **zero** new messages. ✓
7. **Forced courier-booking failures (100 orders).** Corrupt `shipping_address = null` on 100 packing-approved orders, then reply CONFIRM. Every one lands in `blocked` (not `frozen`) — the direct regression pin for the unbounded-courier-retry-loop bug fixed earlier this session. ✓
8. **Sweep must not touch `blocked` rows.** After the block, a full sweep pass causes **zero** state or send changes on any blocked row. ✓
9. **Global invariants.**
   - Every state row has a defined `stage_status` from the enum.
   - `count(order_fulfillment_state) === count(orders)` (idempotency).
   - Every logged event references an existing order (no orphans). ✓

---

## 4. Real production bug found & fixed during this run

**Symptom (Phase 3).** With the master switch off, the sweep froze the first
500 rows (the batch cap) — then re-ran, loaded the same 500 already-frozen
rows again as no-ops, hit the fixpoint detector after 2 passes, and reported
"done" while 1,500 rows still sat unfrozen. In production this would mean
**turning the kill switch off at 2,000 in-flight orders leaves 1,500 of them
still auto-progressing until the sweep eventually reorders them enough to be
seen.**

**Root cause.** `loadActiveFulfillmentStates` sorted by `awaiting_since ASC`.
Once a row was frozen, its `awaiting_since` was stale-old, so it kept
loading first in every subsequent pass — an unbounded starvation of
unhandled rows.

**Fix** (this test run, same commit):
- `state.ts:loadActiveFulfillmentStates` now orders by `updated_at ASC NULLS FIRST` — longest-untouched rows first, so a freshly-frozen row sinks to the back.
- Migration `20260730100000_fulfillment_automation.sql` partial index updated to `(stage_status, updated_at)` to match.

After the fix, the same 2,000-order Phase 3 drains in **5 sweep passes** (2,000 rows ÷ 500 per pass, plus 1 fixpoint-detection pass), all reach `frozen`, and every one carries the correct `frozen_from_status` for a re-sendless resume.

---

## 5. What this does not test

- **Wall-clock throughput against real Postgres.** For that, run the pgbench
  scripts under `load-tests/sql/` — those measure the raw DB layer, not this
  workflow's TS state machine.
- **Real WhatsApp Graph API latency / rate-limiting.** The `sendFulfillmentTemplate`
  path stops at inserting the `messages` row and queueing a `message-send`
  job — the actual Graph POST is a different queue, tested elsewhere.
- **Real courier API failure modes.** We forced the "incomplete shipping
  address" branch to simulate a booking failure; live Leopards/PostEx failures
  (unknown city, HTTP 5xx, throttling) are covered by
  `courier-tracking-poll.test.ts` and `leopards/index.test.ts`.

Each of these is called out because it is genuinely not tested here, not
because it is broken.

---

## 6. Reproduce

```bash
cd apps/worker
npx vitest run src/handlers/fulfillment-automation/scale.test.ts
```

Expected output:

```
✓ src/handlers/fulfillment-automation/scale.test.ts (1 test) ~2 s
  ✓ fulfillment automation @ 2,000-order scale > stays consistent across master toggle flips, sweep passes, and mixed reply distribution
[fulfillment-scale-2k] N=2000 orders, elapsedMs=~2300, states=2000, events=15900, queued_sends=4900, blocked=100
```
