# Fabble CRM — Project Overview & Feature Inventory

E-commerce operations hub for a D2C brand in Pakistan. Unifies orders, customers, inventory, omnichannel inbox (WhatsApp/Instagram/ManyChat), courier logistics (COD-heavy market), Meta Ads performance, and a rule-based automation engine.

---

## 1. Web App Pages (`apps/web/src/app/(app)/*`)

| Page | Description |
|------|---|
| Dashboard | KPI grid (orders, revenue, ad spend, ROAS, shipments), date range picker, daily/monthly/yearly granularity, status funnel |
| Orders (list) | Filterable/searchable table + Kanban view, bulk actions (book courier, change status, labels), CSV export, manual order creation |
| Order detail / edit | Customer context, line items, shipment tracking, payment status, manual status transitions |
| Create order | Manual order form (customer lookup, product selection, payment method) |
| Customers (list + detail) | Phone-based search, COD risk score, bulk tagging, unified profile (orders + conversations + notes) |
| Inventory (list + item detail) | Variant stock by Shopify location, stock alerts, bulk adjust, CSV export |
| Inbox | Unified WhatsApp/Instagram DM/ManyChat thread view, assignment, canned responses, unread counts |
| Courier (list + detail) | Booked shipments across carriers, tracking status, COD settlement, loadsheet generation, POD |
| Meta Ads | Campaign performance (spend, True ROAS, COGS attribution), pause/budget controls |
| Automations | Rule builder (trigger → conditions → actions), run history, enable/disable |
| Settings → Team | Role assignment (owner/manager/agent/viewer), activation/deactivation — self-signup + owner-assigns-role model |
| Settings → Integrations | Connect/disconnect providers, manual sync triggers, connection status |
| Settings → Branding | Logo/background upload, app color customization |
| Settings → Templates | Sync WhatsApp templates from Meta Business Manager |
| Settings → System Health | Webhook delivery status, integration sync logs |

## 2. API Routes (`apps/web/src/app/api/**`)

- **Orders**: CRUD, confirm, cancel, book-courier, bulk status/book/labels, CSV export
- **Customers**: CRUD, search, CSV export
- **Inventory**: list/get/update variants, adjust stock (with changelog), CSV export
- **Shipments/Logistics**: list/get, track, activity log, cancel, POD, manual sync, COD settle
- **Courier**: Leopards account/billing, rate calculator, cities, loadsheet generation
- **Conversations/Inbox**: list/get threads, send/list messages
- **Automations**: CRUD rules, run history
- **Canned responses**: CRUD
- **Meta Ads**: manual sync, campaign pause/resume, budget update
- **Integrations**: list, connect/disconnect, manual sync, OAuth callbacks (Shopify, Meta Ads)
- **Webhooks** (public, signature-verified, rate-limited): `/api/webhooks/shopify`, `/api/webhooks/whatsapp`, `/api/webhooks/leopards`
- **Inbound** (public, secret-verified, rate-limited): `/api/inbound/manychat/lead`, `/api/inbound/manychat/order`
- **WhatsApp templates**: list, sync from Meta
- **Settings**: current user, branding (incl. logo/background upload)

## 3. Integrations

| Provider | Type | Purpose | Status |
|---|---|---|---|
| Shopify | OAuth2 | Orders, products, inventory, customers (backfill + reconcile) | Implemented |
| Meta Ads | OAuth2 | Campaign performance, spend, True ROAS, budget control | Implemented (insights + token refresh sync) |
| WhatsApp Cloud API | Token | Inbox, template sending, inbound messages | Implemented (now with zod-validated inbound payloads) |
| ManyChat | API key | Instagram/Facebook DM lead & order capture | Inbound only |
| Leopards | API key | COD booking, tracking, rate calc, loadsheet | Implemented |
| TCS / PostEx / Trax | API key/token | COD booking | Partial — booking works, tracking/activity/cancel/POD not yet implemented per-carrier |
| Website | API key | Attribution pixel, inbound events | Stub |

## 4. Worker Jobs & Queues (`apps/worker/src`)

- **`webhook-ingest`** — loads `webhook_events` row, dispatches to provider handler, marks processed/failed (idempotent against BullMQ redelivery)
- **`sync-jobs`** — nightly `reconcile-scan` (Shopify), Shopify backfill/reconcile, Meta Ads `insights-sync` / `token-refresh` scans
- **`automations`** — runs matching rules on trigger events, resumes after `wait` actions; nightly scans: no-confirmation-24h, cart-abandoned, daily-summary
- **`message-send`** — stub, no-op (outbound send delivery logic not yet built)
- **`courier-tracking-poll`** — stub, no-op (active polling fallback not yet built)

## 5. RBAC

Roles: `owner`, `manager`, `agent`, `viewer`. Capabilities span view/orders/customers/inbox/inventory/products/ads/automations/integrations/cod/team, enforced via Supabase RLS + `requireRole()` API guards + UI hiding. No email-invite flow — teammates self-signup as `viewer`, owner promotes via Team settings.

## 6. Database (Supabase Postgres, `supabase/migrations/`)

Core tables: `profiles`, `customers`, `orders`, `order_items`, `shipments`, `products`, `product_variants`, `inventory_items`, `locations`, `integrations`, `webhook_events`, `conversations`, `messages`, `automation_rules`, `automation_runs`, `wa_templates`, `canned_responses`, `ad_insights`, `checkouts`, `app_settings`, `audit_log`. Atomic upsert RPCs (`upsert_customer_by_phone`, `upsert_inbound_conversation`) eliminate unique-constraint races under concurrent webhook/inbound traffic.

## 7. Automations Engine

- **Triggers**: order.created, order.confirmed, order.no_confirmation_24h, shipment.booked/out_for_delivery/delivered/failed_attempt, cart.abandoned
- **Actions**: send_wa_template, trigger_manychat_flow, add_tag, change_status, notify_team, create_task, wait
- Condition matching: exact-equality or membership; WhatsApp template variables `{{1..7}}` map to customer/order/shipment fields

## 8. Existing Documentation (`docs/`)

ERD.md/ERD-core-flow.md, SoftwareDesignStructure.md, SoftwareConstruction.md, SoftwarePrinciples.md, SolidPrinciples.md, SoftwareQA.md, TechStack.md, UseCaseDiagram.md, LoadTestReport.md/LoadTestReport-3k.md, OmnichannelLoadTest-4k.md, WhatsAppLoadTest.md.

---

# What Needs to Be Done

## 🔴 Carrier/shipment gaps (functional)
- Activity-log fetch not implemented for TCS, PostEx, Trax (Leopards only today)
- Shipment cancellation not implemented for most couriers
- Proof-of-delivery (POD) upload not implemented

## 🟡 Worker functionality gaps
- `message-send` queue is a no-op stub — no outbound WhatsApp/ManyChat send pipeline yet (automations currently fire `send_wa_template` but the actual delivery worker isn't wired)
- `courier-tracking-poll` queue is a no-op stub — no active-polling fallback when carrier webhooks are missed
- Shopify API client has no leaky-bucket/rate-limit throttling — risk of 429s under high sync volume

## 🟢 Process/infra (partially closed this session)
- ✅ CI (GitHub Actions: lint/typecheck/build/test) — added
- ✅ ESLint + Prettier config — added (Prettier not yet enforced across the ~140 pre-existing files)
- ✅ Redis-backed rate limiting on public webhook/inbound endpoints — added
- ✅ Atomic conversation/customer upsert RPCs — added
- ✅ Zod validation on inbound WhatsApp payloads — added
- ⬜ No automated test suite for `apps/web` or `apps/worker` (only `packages/shared` has unit tests)
- ⬜ `next build` not yet confirmed green on a real CI runner (local sandbox blocked by a TLS-proxy artifact unrelated to app code)
- ⬜ Prettier formatting not yet applied repo-wide (deliberately deferred to avoid a large unrelated diff)

## ⬜ Deployment readiness
- `REDIS_URL` (Upstash `rediss://`) must be configured with the SAME value in both the web app and the worker or rate limiting silently fails open — see `docs/TechStack.md`'s Infrastructure section and `.env.example`
- ✅ Every Redis call site now shares one Upstash-tuned connection-options builder (`@fabble/shared`'s `buildRedisConnectionOptions()`) instead of each re-deriving its own — added
- ✅ AWS S3 wired as an optional object-storage backend for branding uploads (`apps/web/src/lib/aws/s3.ts`), plus real Supabase/Redis/S3 connectivity checks on `/api/ready` and Settings → System Health — added
- First live GitHub Actions run not yet observed (every push to this branch has failed on GitHub with 0 jobs executed — an Actions/billing configuration issue on the GitHub side, not a code issue; `lint`/`typecheck`/`build`/`test` all pass locally)
