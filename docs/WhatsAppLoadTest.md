# Fabble CRM — WhatsApp Ingestion Load Test (15 msgs/sec, 60s)

**Date:** 2026-06-23
**Branch:** `claude/crm-fable5-stepwise-141zed`

## Scope & method

Same constraint as the other load tests in this repo (`docs/LoadTestReport.md`,
`docs/LoadTestReport-3k.md`): no Docker, no live Supabase project, no
PostgREST — so the real Next.js `POST /api/webhooks/whatsapp` HTTP route
and the real BullMQ worker process could not be run directly. Instead,
this test reproduces the **exact pipeline the code executes**, statement
for statement, against the real schema on local Postgres:

1. **Route handler step** (`apps/web/src/app/api/webhooks/whatsapp/route.ts`):
   idempotent insert into `webhook_events`, keyed on `(provider, external_id)`
   — in production `external_id` is `sha256(rawBody)`; here it's the
   per-message id from a pool smaller than the message count, to
   deliberately reproduce Meta's retry-delivery behavior.
2. **Identity resolution** (`packages/shared/src/identity.ts` →
   `upsert_customer_by_phone` RPC): the atomic phone/wa_id upsert added in
   the F1/F2 fix.
3. **Conversation find-or-create** (`apps/worker/src/handlers/whatsapp/index.ts`
   `upsertWhatsAppConversation`): insert-or-bump on `(channel,
   external_thread_id)`.
4. **Message insert**, idempotent on `external_message_id` (the same
   `ON CONFLICT (external_message_id) DO NOTHING` the worker uses).

Driven via `pgbench -R 15 -T 60` (rate-limited to 15 transactions/sec for
60 seconds — pgbench's built-in throughput throttle), 8 clients / 4
threads, against `fabble_load` (same database used for the 10k/3k tests,
all 30 migrations applied).

Not covered by this test (out of scope without a live stack): HMAC
signature verification over HTTP, the BullMQ enqueue/dequeue hop itself,
outbound Graph API calls (media download, template/reply sends), and the
Next.js route's auth-bypass middleware. The signature-verification code
(`verifyMetaSignature`, HMAC-SHA256 + `timingSafeEqual`) and the BullMQ
job config (5 attempts, 1m→5m→30m→2h backoff) were inspected by code
reading, not exercised here.

## Result

```
duration: 60 s
number of transactions actually processed: 853
number of failed transactions: 0 (0.000%)
number of transactions above the 1000.0 ms latency limit: 0/853 (0.000%)
latency average = 5.816 ms
latency stddev = 1.843 ms
rate limit schedule lag: avg 0.205 (max 4.038) ms
tps = 14.24 (target 15)
```

**853 inbound-message deliveries processed in 60 seconds, 0 errors, 0
latency-limit breaches, ~5.8ms average per delivery** (full
webhook-event-store → identity-resolve → conversation-upsert →
message-insert pipeline, per delivery).

## Idempotency check

The message-id pool (850 values drawn from 853 deliveries) deliberately
forced ~38% of deliveries to be retries of an id already seen — exactly
what Meta's webhook retry behavior looks like in production.

| Check | Result |
|---|---|
| `webhook_events` rows | 532 |
| Distinct `external_id` in `webhook_events` | 532 |
| `messages` rows | 532 |
| Distinct `external_message_id` in `messages` | 532 |

All four numbers match exactly — **every retried delivery was correctly
deduplicated at both idempotency layers** (`webhook_events` on
`(provider, external_id)`, `messages` on `external_message_id`); no
duplicate rows, no errors surfaced from the `ON CONFLICT ... DO NOTHING`
paths.

## Identity & conversation correctness

| Check | Result |
|---|---|
| Distinct WhatsApp contacts created (`customers`) | 194 (out of a 200-number pool — expected coverage at 853 draws) |
| Distinct `conversations` (channel=whatsapp) | 194 — exactly matches customer count, 1:1 as expected |
| Conversation `unread_count` accumulation | Correct — busiest simulated threads (repeat senders) landed at 9–11 unread, matching how many times that number was drawn |

No identity-merge races, no conversation-upsert races, no oversell-style
data corruption at this concurrency/throughput level. This is consistent
with expectations: 15 msgs/sec spread across a 200-number pool is far
below the concurrency level (40 clients hammering 50 *hot* phone numbers
simultaneously) that was needed to originally expose the identity race in
`docs/LoadTestReport.md` (F1) — this test confirms normal/expected
WhatsApp traffic volume is comfortably inside the safe zone, not that the
race is impossible at higher concurrency (it already was fixed and
re-verified there).

## Observations (not new bugs, carried from code reading)

- **No rate limiting on the webhook route itself** — the only backpressure
  mechanism is BullMQ's retry/backoff (5 attempts, 1m→5m→30m→2h, then
  dead-letter via `removeOnFail: false`). At 15 msgs/sec this is a
  non-issue; if WhatsApp traffic spikes far beyond normal volume, the
  route will keep accepting and enqueuing — the queue, not the HTTP
  endpoint, is the throttle point.
- The conversation upsert (`upsertWhatsAppConversation`) is select-then-
  write, not atomic — same category of hazard as the original identity
  race (F1), just on a different table. Not triggered at this load
  (200-number pool, 15/sec), but the same risk applies if many messages
  from the *same* WhatsApp number arrive in a tight burst (e.g. a user
  spamming send). Not in scope to fix here since it wasn't asked for, but
  worth flagging given the precedent.

## Reproducibility

Script: `/tmp/loadtest/whatsapp_ingest.sql`, run via:
```
pgbench -n -c 8 -j 4 -R 15 -T 60 -L 1000 -f whatsapp_ingest.sql fabble_load
```
No application code was modified to run this test.
