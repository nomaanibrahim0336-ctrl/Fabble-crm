# Fabble CRM — Completion Audit (with live smoke)

**Date:** 2026-08-02 (UTC)  
**Production web:** https://fabble-crm-web.vercel.app  
**Prod branch tip:** `e73a566` (Automations Master Control merged)  
**Smoke artifact:** [crm-prod-smoke-2026-08-02.json](./crm-prod-smoke-2026-08-02.json)

This report refreshes the static maturity audit with **runtime evidence** (Vercel probes, Supabase row checks, unit-test green runs, Vercel runtime logs/errors).

---

## Executive scores

Two lenses are reported so “code built” is not confused with “prod currently draining work.”

| Lens | Done | Left |
|------|------|------|
| **Product / code completeness** (features built in repo) | **~85%** | **~15%** |
| **Production operational readiness** (live stack today) | **~72%** | **~28%** |

Operational readiness is lower because the worker is **off**, `CRON_SECRET` is **unset**, all automation rules are **inactive**, and WhatsApp / Meta Ads are **disconnected**.

```mermaid
pie title Product code completeness
  "Done" : 85
  "Left" : 15
```

```mermaid
pie title Production operational readiness
  "Ready" : 72
  "Blocked_or_off" : 28
```

---

## Pillar scores (code completeness)

| Pillar | Done | Left | Runtime note |
|--------|------|------|--------------|
| **Foundation** | **88%** | **12%** | `/api/health` + `/api/ready` green (Supabase, Redis, S3 all ok) |
| **Architecture** | **90%** | **10%** | Unchanged; web→queue→worker shape confirmed by webhook history |
| **Automations** | **88%** | **12%** | Clock row exists; **all 7 rules inactive**; `automation_runs = 0` |
| **Queue management** | **87%** code / **70%** ops | **13% / 30%** | Redis ready; **worker mode = off**; 6 `webhook_events` still `received` |
| **Load management** | **78%** code / **65%** ops | **22% / 35%** | Rate limits exist; **`CRON_SECRET` missing** → daily worker-tick 503; past Upstash 500k burn incidents |

---

## Domain scores (code completeness)

| Domain | Done | Left | Live data signal |
|--------|------|------|------------------|
| Orders / Shopify | 93% | 7% | Shopify **connected**; 14 orders |
| Couriers (PostEx + Leopards) | 84% | 16% | Both **connected**; 8 shipments |
| Inbox / WhatsApp | 86% | 14% | WhatsApp **disconnected**; 9 conversations |
| Meta Ads | 89% | 11% | Meta **disconnected**; `ad_insights_daily = 0` |
| Inventory (pools) | 85% | 15% | UI present; pools migration applied earlier |
| Accounting (P&L) | 93% | 7% | Pages hit in last 24h logs |
| Dashboard KPIs | 91% | 9% | `/` serving |
| Settings / Integrations | 83% | 17% | 5 integrations; Website still stub |

---

## Live smoke results (2026-08-02)

| Check | Result | Evidence |
|-------|--------|----------|
| `GET /api/health` | **PASS** 200 | `{"status":"ok"}` |
| `GET /api/ready` | **PASS** 200 | supabase/redis/s3 all `ok` |
| `GET /login`, `/privacy` | **PASS** 200 | HTML served |
| Clock / worker / integrations / ads APIs without session | **PASS** 401 | Auth gate correct |
| `GET /api/cron/worker-tick` | **FAIL ops** 503 | `CRON_SECRET is not set` |
| Unit tests (this run) | **PASS** | shared 103, couriers 44, worker 58, web 152 (**357** total) |
| CI on prod branch | **PASS** | Latest CI + Deploy Vercel Production green after PR #35 |
| Sync-timings PR #37 | **OPEN** | Editable Courier/Inbox/Meta/Shopify timings not merged to prod yet |

### Supabase singleton / volume snapshot

| Key | Value |
|-----|-------|
| `automation_clock_settings` | scanners + sync columns present (courier 180, meta 180, shopify 02:00 UTC, inbox 15) |
| `worker_settings.mode` | **`off`** (updated 2026-08-02 06:04 UTC) |
| Integrations | shopify/leopards/postex **connected**; meta_ads/whatsapp **disconnected** |
| `webhook_events` | processed 167 · skipped 7 · **received 6** (stranded) |
| `automation_rules` | 7 rows, **all inactive**, mode `event` |
| `automation_runs` | **0** |
| Orders / shipments / conversations | 14 / 8 / 9 |

### Vercel last-24h traffic (top paths)

Healthy app traffic on `/orders`, `/`, `/inbox`, `/automations`, `/settings/*`, `/accounting`, `/ads`, `/courier`. Heavy `/api/admin/worker` polling from System Health.

### Material runtime risks (7d error clusters)

1. **`CRON_SECRET` unset** — daily Hobby wake cannot authenticate (confirmed again this smoke).  
2. **Worker mode `off`** — scheduled jobs (courier poll, Meta insights, Shopify reconcile, scanners) do not run until mode is `auto`/`manual` and a worker is awake.  
3. **Historical Upstash command cap (500k)** — Shopify webhook enqueue failures (2026-07-31). Redis is healthy *now*, but load posture remains fragile on free/low tiers.  
4. **Historical ECS `ServiceNotFoundException`** on `/api/admin/worker` — wake path needs a valid ECS service when using AWS scale-to-zero.  
5. **Stale session refresh errors** in middleware (noise, not outage).

---

## What is left (~15% product / ~28% ops)

### Product gaps (code)

1. Website inbound pipeline (registry-only today)  
2. Courier parity (PostEx POD/activity; TCS/Trax depth)  
3. Non-WhatsApp outbound (501)  
4. Meta CAPI Purchase  
5. BullMQ depth / failed-job ops UI  
6. Doc drift (ProjectOverview still mentions stub queues)  
7. Merge + redeploy **PR #37** so clock sync timings drive worker schedulers in production  

### Ops actions to raise readiness toward ~85%+

1. Set Vercel env **`CRON_SECRET`** and verify daily `worker-tick`  
2. Set System Health worker mode to **`auto`** (or `manual` + keep worker up)  
3. Reconnect **WhatsApp** and **Meta Ads** if those domains should produce live data  
4. Activate needed **automation rules**  
5. Clear / reprocess 6 stranded `webhook_events` (`status=received`)  
6. Merge PR #37 (sync source timings) and redeploy worker  

---

## Bottom line

| Scope | Done | Left |
|-------|------|------|
| **Overall product (code)** | **~85%** | **~15%** |
| **Overall production ops (today)** | **~72%** | **~28%** |
| Foundation | 88% | 12% |
| Architecture | 90% | 10% |
| Automations (code) | 88% | 12% |
| Queue management (code / ops) | 87% / 70% | 13% / 30% |
| Load management (code / ops) | 78% / 65% | 22% / 35% |

**Verdict:** The platform is largely built. Live smoke proves the web app and data plane (Supabase/Redis/S3) are healthy, auth gates work, and unit suites are green. The main gap between “85% product” and “production doing the work” is **ops configuration**: turn the worker on, set `CRON_SECRET`, reconnect channels, activate rules, and merge remaining sync-timing work.
