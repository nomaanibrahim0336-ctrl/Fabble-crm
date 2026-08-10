# Oracle Cloud migration — handoff notes

*Written 2026-08-10. Read this before touching deployment, encryption keys,
Redis config, or the AWS/Oracle infrastructure. It records what changed, why,
and what will break if it is undone.*

> **No secrets in this file.** Values are referenced by name only. The real
> ones live in Vercel's environment variables and in `/opt/fabble-crm/.env`
> on the worker VM (root-owned, mode 600). Do not paste any of them here —
> git history is forever, and this repo's visibility should not be assumed
> private.

---

## 1. What changed

### A. Worker + Redis moved off AWS to Oracle Cloud

| | Before | After |
|---|---|---|
| Worker | AWS ECS Fargate | Oracle Cloud Always Free VM, systemd unit `fabble-worker` |
| Redis | Redis Cloud free tier | Self-hosted on the same VM |
| Web | Vercel | Vercel (unchanged) |
| Database | Supabase | Supabase (unchanged) |

VM: Ubuntu 22.04.5 LTS, x86_64, `VM.Standard.E2.1.Micro` (1/8 OCPU, 1 GB RAM
\+ 2 GB swap). Public IP is in the OCI console and in `deploy/oracle/firewall-rules.md`.

On the VM:

- **Redis 8.10.0** from `packages.redis.io` — loopback-only, password-protected,
  `maxmemory 150mb`, AOF on
- **stunnel on 6380** — TLS front door, because Vercel enqueues jobs directly
  rather than going through the worker
- **Let's Encrypt cert** for the VM's `sslip.io` name (free wildcard DNS, no
  domain purchase needed). Auto-renews; current cert expires **2026-11-07**
- **Node 22 worker**, hardened: `ProtectSystem=strict`, `NoNewPrivileges`,
  `Restart=always`
- **iptables**: 22 (admin IP only), 80 (cert renewal), 6380 (Redis TLS).
  Port 6379 is never exposed

Vercel's `REDIS_URL` points at `rediss://…:6380`. Provisioning lives in
`deploy/oracle/`.

### B. Production bug — `CREDENTIALS_ENC_KEY` drift

`CREDENTIALS_ENC_KEY` encrypts `integrations.credentials_encrypted` (the
Shopify / PostEx / Leopards API tokens). It had drifted to a value that
decrypted **none** of the stored rows.

This had been broken on **ECS too**, for an unknown period — ECS had no Sentry
DSN, so the failures were invisible. The Oracle migration did not cause this;
it exposed it, because the Oracle worker *does* have a DSN.

Fixed by aligning the key across Vercel and the VM, then reconnecting all
three integrations through the UI so their credentials were re-encrypted under
the current key. Verified 3/3 decrypt using the worker's own compiled crypto
against live rows, and by running `courier-tracking-poll` for real.

**Diagnostic trap worth remembering:** `integrations.last_sync_at` is bumped by
`/api/integrations/[provider]/sync` *before* anything decrypts. A fresh
`last_sync_at` is therefore **not** evidence that a credential works. This
nearly sent the diagnosis the wrong way.

Envelope format, for reference — AES-256-GCM, no AAD:

```
[0]      version byte (0x01)
[1..13)  IV       (12 bytes)
[13..29) GCM tag  (16 bytes)
[29..]   ciphertext
```

### C. Production bug — PostEx parameter name

`packages/couriers/src/postex.ts` called `/v1/get-all-order` with
`orderStatusID` (capital `ID`) plus a redundant `fromDate`/`toDate` pair.
PostEx's Spring Boot trace named the missing parameter outright:
`Required Integer parameter 'orderStatusId' is not present`.

Every scheduled `courier-tracking-poll` run had been failing this call
silently. Also predates the migration. Fixed and verified against the live API.

### D. Redis 6.0.16 → 8.10.0

Ubuntu's repo tops out at 6.0.16, below BullMQ 5.x's stated minimum of 6.2.0.
Upgraded in place from the official repo; all keys survived (`DBSIZE` checked
either side).

Two traps, both now encoded in `setup-oracle-vm.sh`:

1. The upgrade stops at an interactive conffile prompt and dpkg dies on EOF.
   Needs `DEBIAN_FRONTEND=noninteractive` with `--force-confold --force-confdef`.
2. The official package ships a `Type=notify` unit but never sends the
   `sd_notify` readiness signal. Redis starts fine and logs "Ready to accept
   connections", then systemd kills it on timeout. Fixed with a drop-in
   override setting `Type=simple` — *not* by editing the vendor unit.

### E. "Run now" on Settings → Automation Clock

Every scheduled job can now be enqueued on demand instead of waiting for its
interval. Route: `POST /api/settings/automation-clock/run-now`, gated on
`automations.edit`. The five jobs that can message real customers show a
confirmation dialog first.

The auth check deliberately runs **before** Zod validation, so an invalid
payload returns 401 rather than a validation error — otherwise the endpoint
would leak its own schema to unauthenticated callers.

### F. Automation scanners bounded

`runNoConfirmationScan` and `runCartAbandonedScan` in
`apps/worker/src/handlers/automations/index.ts` selected candidates with no
`.limit()`. PostgREST caps at `max-rows` (1000) and returns the truncated page
with a **200**, so this was silent truncation, not a crash.

A third read in the same function was worse: the dedupe pulled every
`entity_id` those rules had ever touched. Truncated, that Set silently goes
partial — and a partial dedupe on this path re-messages real customers. It is
now scoped to the current batch's ids, which is both bounded and exact.

Sort direction differs between the two scanners and is load-bearing; see the
comments in the source before changing either.

### G. ECS decommissioned (scaled, not deleted)

`fabble-crm-worker-543e` (cluster `default`, `us-east-1`) is at desired count
**0**, 0 running tasks. Service and task definitions still exist as a one-command
rollback. Redis Cloud likewise still exists, unused.

---

## 2. Live architecture

```
Vercel (apps/web, Next.js)
    │
    ├── Supabase (Postgres) ── unchanged
    │
    └── REDIS_URL → rediss://…:6380 (TLS)
                          │
                    Oracle Cloud VM
                          │
                    stunnel :6380 → Redis :6379 (loopback)
                          │
                    fabble-worker.service (Node 22, BullMQ)
                          │
                    Supabase + Shopify / PostEx / Leopards / Meta
```

AWS ECS and Redis Cloud are idle, scaled to zero, and **not in the request path**.

---

## 3. Do not touch without reading this

| Thing | Why |
|---|---|
| `CREDENTIALS_ENC_KEY` | Change it anywhere (Vercel, VM `.env`) without re-encrypting `integrations.credentials_encrypted` and every integration breaks **silently** — no crash, just decrypt failures on a 3-hourly cron. Never change it without reconnecting Shopify/PostEx/Leopards immediately after. |
| `/opt/fabble-crm/.env` | Root-owned, mode 600. Holds that key plus the Redis password and the Supabase service-role key. Back up before overwriting. |
| `/etc/redis/redis.conf` | `CONFIG`, `FLUSHALL`, `FLUSHDB` renamed/disabled and `SHUTDOWN` renamed, deliberately. Not a bug. |
| `redis-server.service.d/override.conf` | Sets `Type=simple`. Delete it and Redis stops starting — systemd waits ~90s for a signal that never arrives, then kills a healthy process. |
| Port 6379 | Never open it in the OCI Security List or the local firewall. Only 6380 (TLS via stunnel) is public. |
| `deploy/oracle/setup-oracle-vm.sh` | Encodes several hard-won fixes: Redis repo choice, the systemd override, firewall-before-certbot ordering, Redis bind syntax. Patch it; don't regenerate it. |
| Branch `claude/crm-fable5-stepwise-141zed` | **Auto-deploys to Vercel on every push.** |
| ECS `fabble-crm-worker-543e` / Redis Cloud | The rollback path. Get explicit sign-off before deleting. |

---

## 4. Test status as of 2026-08-10

| Phase | Result |
|---|---|
| Static (lint / typecheck / build) | 0 errors, clean, exit 0 |
| Unit tests | **364 passed, 0 failed** — shared 103, couriers 44, web 155, worker 62 |
| API contract (`tests/`) | 32 passed, 0 failed, **89 skipped** |
| E2E UI | **Not run** |
| Data-volume | **Not run** — static audit only |

The 89 skipped specs and both un-run phases need seeded QA accounts. See
`tests/fixtures/README.md`. At the time of writing no QA environment existed:
no Docker and no Supabase CLI locally, and the only reachable database was
production holding real customer data. Prefer a Supabase branch over seeding
production.

Nothing above is marked passing that was not observed passing.

---

## 5. Drift checks for the next session

```bash
# Production health
curl -s https://fabble-crm-web.vercel.app/api/ready
# expect: {"status":"ready","checks":{"supabase":{"ok":true},"redis":{"ok":true},"s3":{"ok":true}}}

# VM services (substitute the real host)
ssh ubuntu@<oracle-vm> 'systemctl is-active redis-server stunnel4 fabble-worker'
# expect: active / active / active

# ECS should still be at 0 unless intentionally restored
aws ecs describe-services --region us-east-1 --cluster default \
  --services fabble-crm-worker-543e \
  --query 'services[0].{desired:desiredCount,running:runningCount}'
```

---

## 6. Carried over, not fixed

Unrelated to this work, still open: inventory `avg_cost`/COGS unpopulated (no
real purchases recorded yet), Supabase "Leaked Password Protection" disabled,
WhatsApp integration disconnected, Next.js 14→16 upgrade pending, some
stranded `webhook_events` rows, RLS policy consolidation for performance.
