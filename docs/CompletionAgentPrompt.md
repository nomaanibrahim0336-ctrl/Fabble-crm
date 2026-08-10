# Fabble CRM — Full Completion Agent Prompt

Copy everything below the line into a new Cursor Cloud / coding agent session.

---

## Mission

You are completing **Fabble CRM** (`nomaanibrahim0336-ctrl/Fabble-crm`) from ~**85% product / ~72–83% ops** to a **fully runnable production system**: web + worker + queues + integrations + automations + sync modes working end-to-end, without breaking the live stack.

**Production web:** https://fabble-crm-web.vercel.app  
**Prod branch (auto-deploys Vercel):** `claude/crm-fable5-stepwise-141zed`  
**Stack:** Vercel (web) + Supabase (Postgres) + Oracle Always Free VM (worker + Redis 8 via stunnel `:6380`)

Read first (mandatory):

1. `docs/OracleMigrationHandoff-2026-08-10.md` — especially **§3 Do not touch**
2. `docs/CompletionAudit-2026-08-02.md` — gaps and scores
3. Recent prod work already shipped: always-live sync modes (inbox/Shopify/courier), Meta twice-daily insights, Leopards dormant handling (default book → PostEx)

Work in feature branches `cursor/<descriptive-name>-3c47`, commit/push often, open/update PRs, merge to prod only when verified. Prefer small, shippable PRs over one mega-diff.

---

## Absolute no-touch (do not change unless user explicitly orders it + you have a rollback plan)

| Area | Why |
|------|-----|
| `CREDENTIALS_ENC_KEY` (Vercel or VM) | Silent decrypt death for Shopify/PostEx/Leopards unless every integration is reconnected immediately after |
| `/opt/fabble-crm/.env` on Oracle VM | Root 600; encryption + Redis + service role |
| `/etc/redis/redis.conf` dangerous commands disabled | Intentional hardening |
| `redis-server.service.d/override.conf` (`Type=simple`) | Removing it makes systemd kill healthy Redis |
| Opening Redis **port 6379** publicly | Only **6380 TLS (stunnel)** may be public |
| Regenerating `deploy/oracle/setup-oracle-vm.sh` from scratch | Encodes hard-won Redis/systemd/firewall/certbot fixes — patch carefully only |
| Deleting ECS `fabble-crm-worker-543e` or Redis Cloud | Rollback path; needs explicit sign-off |
| Pasting secrets into git / docs / chat | Reference by name only |

Also: do **not** message real customers while testing (no-confirmation / abandoned-cart / fulfillment / schedule-tick / daily-summary). Prefer inactive rules, dry-run, or confirmation-gated Run now. Prefer **PostEx** over Leopards for booking until Leopards reactivates the dormant merchant account.

---

## Definition of done (all must pass)

### A. Runtime health

- [ ] `curl -s https://fabble-crm-web.vercel.app/api/ready` → `ready` with supabase/redis/s3 ok
- [ ] Oracle: `redis-server`, `stunnel4`, `fabble-worker` all `active`
- [ ] System Health worker mode is **`auto`** (or documented `manual` with worker kept up)
- [ ] Vercel **`CRON_SECRET`** set; `GET /api/cron/worker-tick` authenticates (not 503)
- [ ] No growing backlog of stranded `webhook_events` with `status=received` (reprocess or always-live catch-up verified)

### B. Integrations (connected + proven)

- [ ] Shopify connected; webhook → order upsert path verified
- [ ] PostEx connected; book + tracking poll / webhook path verified
- [ ] Leopards: either reactivated by merchant **or** clearly marked dormant in UI with PostEx as default (do not pretend Leopards books work)
- [ ] WhatsApp connected if inbox is in scope; inbound webhook + outbound send verified
- [ ] Meta Ads connected if ads is in scope; insights twice-daily schedule + pause/resume immediate refresh verified
- [ ] Never “fix” credentials by rotating `CREDENTIALS_ENC_KEY`

### C. Sync / Automation Clock (already partially shipped — verify + finish)

- [ ] Inbox / Courier / Shopify: **always_live** by default (activity → debounced job; idle = no cron); Interval mode still works
- [ ] Meta insights: twice-daily times user-configurable; pause/resume refreshes immediately
- [ ] Saving Automation Clock reloads worker schedulers; Run now works for each job
- [ ] Worker restarted / clock reload after any mode migration

### D. Automations & fulfillment

- [ ] Activate only rules the merchant wants; document which stay off
- [ ] Schedule modes / quiet hours / clock scanners bounded (no unbounded PostgREST pages)
- [ ] Fulfillment automation: master switch + stages documented; default courier **postex** while Leopards dormant
- [ ] `automation_runs` evidence for at least one safe non-customer-facing path (or confirmed Run now with confirmation)

### E. Product gaps from audit (implement or explicitly defer with ticket)

Priority order:

1. **Ops unblockers first** (CRON_SECRET, worker auto, stranded webhooks, reconnect WA/Meta)
2. **BullMQ depth / failed-job ops UI** on System Health
3. **Courier parity** (PostEx POD/activity depth; TCS/Trax only if credentials exist — else leave stub honest)
4. **Website inbound pipeline** if still registry-only
5. **Non-WhatsApp outbound** or honest 501 with UI disable
6. **Meta CAPI Purchase** if Meta is connected and required
7. **Doc drift** (`ProjectOverview` / guides vs Oracle + always-live reality)
8. Inventory `avg_cost`/COGS only if real purchase data exists — do not fake costs

### F. Quality gates

- [ ] `npm run typecheck` / package builds green
- [ ] Relevant unit tests green; add tests for any new sync/ops behavior
- [ ] Do **not** seed production with load-test data; use Supabase branch / fixtures if QA needs data (`tests/fixtures/README.md`)
- [ ] After merge to `claude/crm-fable5-stepwise-141zed`, confirm Vercel deploy success status on the commit

---

## How to work

1. **Discover:** re-smoke `/api/ready`, System Health, integrations rows (no secrets), `automation_clock_settings`, worker mode, stranded webhooks, clock modes.
2. **Ops first:** anything that stops the system from running (CRON_SECRET, worker mode, reconnects) before large feature work.
3. **Code second:** finish product gaps with small PRs; reuse existing patterns (`@fabble/shared` jobs, BullMQ queues, `enqueue*OnActivity`, Automation Clock).
4. **Never** open 6379, rewrite enc key, or delete ECS/Redis Cloud.
5. **Leopards dormant:** if API still returns dormant, keep PostEx default; improve UX only — do not invent fake booking success.
6. **Always-live:** do not reintroduce idle polling for inbox/courier/Shopify when mode is `always_live`.
7. **Ship:** branch → commit → push → PR → verify → merge prod → confirm Vercel; restart Oracle worker when scheduler/schema changes.

---

## Success statement (end of run)

Produce a short completion report:

1. What was completed (ops + code)
2. What remains blocked on humans (Leopards reactivation, Meta/WA business accounts, rule activation choices)
3. Scores: product % and ops % after your work
4. Commands/evidence that prove ready (`/api/ready`, worker active, cron tick, sample sync)

Do not claim 100% if a no-touch or third-party account block remains — mark those as **external blockers** and maximize everything else.
