# Queue & Load Ops Hardening (2026-08-02)

Raises **Queue management** and **Load management** from ops-weak (~70% / ~65%) toward production-proper behavior.

## Code shipped

| Change | Effect |
|--------|--------|
| System Health → **Queues & load** card | Live BullMQ waiting/active/delayed/failed per queue |
| `GET /api/admin/queues` | Metrics + wake backend + CRON_SECRET flag + stranded/DLQ counts |
| `POST /api/admin/webhooks/reprocess` | Requeue stranded `received` and/or DLQ `failed` |
| `WORKER_WAKE_URL` wake path | Railway/generic wake when ECS is absent |
| Idle-shutdown guard | Do **not** exit if nothing can wake the process again |
| `webhook-ingest` concurrency **3** | Less head-of-line blocking under burst |
| Worker mode set to **`auto`** in prod DB | Ready for wake-on-enqueue / cron |

## Operator checklist (required for ~90%+ ops)

1. **Vercel → Environment Variables (Production)**  
   - Set `CRON_SECRET` to a long random string (same value Vercel Cron will send as `Authorization: Bearer …`).  
   - Redeploy web after setting it.
2. **Wake backend** (pick one)  
   - **ECS:** `AWS_REGION`, `ECS_CLUSTER`, `ECS_SERVICE` (+ credentials), **or**  
   - **HTTP:** `WORKER_WAKE_URL` (Railway redeploy/restart webhook), optional `WORKER_WAKE_TOKEN`.
3. **Worker host**  
   - Redeploy Railway/ECS worker so concurrency + idle-shutdown guard ship.  
   - Confirm System Health shows mode **Auto** and wake backend ≠ None.
4. **Drain stranded Shopify events** (6 rows from 2026-07-31 Upstash burn)  
   - System Health → **Reprocess stranded**.
5. Keep Upstash command budget healthy — avoid leaving worker always-on without need; Auto + wake is the intended model.

## Target scores after checklist

| Pillar | Before (ops) | After code | After ops checklist |
|--------|--------------|------------|---------------------|
| Queue management | ~70% | ~88% | **~92%** |
| Load management | ~65% | ~82% | **~90%** |

Remaining ~8–10%: Hobby 1×/day cron ceiling, distributed circuit breakers, adaptive backpressure.
