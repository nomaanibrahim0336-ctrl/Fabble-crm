# Fabble CRM

Ecommerce Operations Hub for a D2C brand in Pakistan. A single place to manage orders, customers (CRM), inventory, a unified messaging inbox (WhatsApp / Instagram / Facebook), Meta Ads insights, courier bookings & tracking, and automations.

> **Status:** Orders + CRM + Inventory modules (spec 6.2 / 6.3 / 6.4). Monorepo scaffolding, the full Postgres/Supabase schema (RLS on everything), Supabase email/password auth with role-based access, the Settings → Integrations framework (AES-256-GCM credential vault + provider registry + connect/disconnect API), the Shopify OAuth flow (connect → consent → callback → encrypted token + webhook registration), the `normalizePhone()` utility and the phone-first identity-resolution helper, the `/api/webhooks/shopify` receiver plus the worker's `webhook-ingest` queue processing for orders, customers, products/variants, inventory levels, fulfillments, checkouts and app uninstall, and the `sync-jobs` queue (one-time backfill + nightly `reconcile-scan`). The Orders module: an `/orders` list (filter by status/channel, search by order #/name/phone) and `/orders/:id` detail page (line items, shipping, customer COD-risk card, append-only timeline), backed by `GET /api/orders`, `GET/PATCH /api/orders/:id`, and `POST /api/orders/:id/confirm|cancel` — confirm/cancel enforce the order status-transition guard (`packages/shared/src/orders.ts`) and commit/release inventory at the default location. The CRM module: a `/customers` list (search, COD-risk filter, "repeat buyers" segment) and `/customers/:id` Customer 360 page (lifetime value/AOV, order history, editable notes/tags/COD-risk override), backed by `GET /api/customers` and `GET/PATCH /api/customers/:id`. The Inventory module: an `/inventory` matrix (product → variant rows × location columns, available/committed stock, low-stock alerts) with an Adjust-stock dialog and an `/inventory/:variantId` movement-history page, backed by `POST /api/inventory/adjust` — adjustments are applied atomically via the `adjust_inventory_level()` Postgres function (records an `inventory_movements` audit row) and best-effort pushed to Shopify via `inventory_levels/adjust.json` when the variant/location are mapped. And now the Courier module (spec 5.5.1 / 6.7): a "Book courier" action on `/orders/:id` (packed → booked) that books a Leopards shipment via `POST /api/orders/:id/book-courier` — looks up the destination city through Leopards' `getAllCities`, books the packet, records a `shipments` row and a `shipment_booked` timeline event; the order detail page's new Shipment card shows CN #, status, COD amount/settlement and a "Refresh tracking" action (`POST /api/shipments/:id/track`, normalizes Leopards' raw status and advances the order status when the transition is legal); and a `/courier` page (All / Exceptions / COD Reconciliation tabs) listing shipments with a bulk "mark settled" action (`POST /api/shipments/cod-settle`, owner/manager only). And now manual order creation (spec 6.2): a "New order" button on `/orders` (owner/manager/agent) opens `/orders/new`, a phone-first form that looks up an existing customer by phone (showing their COD-risk badge), lets staff pick variants from a live-stock catalogue and set channel (Instagram DM / WhatsApp / Manual)/payment method/shipping fee/discount, and submits to `POST /api/orders` — which resolves/creates the customer via `upsertCustomerByIdentity`, snapshots item titles/SKUs/prices, allocates a `HUB-1001`-style order number (`generate_order_number()` Postgres sequence), inserts the order + items at status `new`, and writes an `order_created` timeline event; if the resolved customer is COD-`blocked`, the API returns `409 BLOCKED_CUSTOMER` and the form shows a "Create anyway" override. The Orders module now also has bulk operations and a Kanban view (spec 6.2): row checkboxes on `/orders` (table view) drive a bulk action bar — "Confirm"/"Mark packed" (`POST /api/orders/bulk/status`), "Cancel" with a shared reason (same endpoint), "Book courier" for multiple packed orders in one go (`POST /api/orders/bulk/book`, reuses one connected Leopards client), and "Print labels" which merges every selected order's courier label into a single PDF via `pdf-lib` (`POST /api/orders/bulk/labels`); the bulk status endpoint mirrors confirm/cancel's inventory commit/release and skips/report illegal transitions per-order rather than failing the whole batch. A Table/Kanban toggle on `/orders` switches to a drag-and-drop Kanban board (one column per status) where dragging a card to another column calls the bulk status endpoint for that single order, client-side-guarded by `canTransitionOrderStatus` (dropping onto "Booked" is rejected — courier booking stays on the order detail page). And now Dashboard v1 (spec 6.1): `/` is a single-screen business pulse with a Today/7D/30D/Custom date-range selector reflected in the URL (`dashboard-range.tsx`); Row 1 KPI cards (Revenue delivered, Orders, Pending Confirmations, In Transit, Delivered %, Return %, Ad Spend, True ROAS) computed from `orders`/`shipments`/`ad_insights_daily` for the selected range (Pending Confirmations/In Transit are live snapshot counts); Row 2 Recharts (`dashboard-charts.tsx`) — Orders & revenue by day, order status funnel, and ad spend vs delivered revenue (dual axis); Row 3 action lists — orders awaiting confirmation >12h, failed delivery attempts, low-stock variants (≤ reorder point), unread conversations, and unsettled COD per courier — each linking into the relevant module. Phase 1 (Core Operations) is now complete. And now the WhatsApp Cloud API foundation (spec 5.3): connecting WhatsApp under Settings → Integrations validates the permanent token + phone number id against `GET /{phone_number_id}` and stores the verified display number as the external account id; `GET/POST /api/webhooks/whatsapp` is a public, signature-verified receiver (`X-Hub-Signature-256` HMAC-SHA256 with `META_APP_SECRET`, timing-safe compare, `hub.challenge` handshake using `WHATSAPP_VERIFY_TOKEN`) that stores each delivery in `webhook_events` (idempotent on a body-hash `external_id`) and enqueues a `webhook-ingest` job; the worker's new WhatsApp handler (`apps/worker/src/handlers/whatsapp`) processes inbound messages (resolving/creating the customer via `upsertCustomerByIdentity` on `wa_id`, upserting the `conversations` thread, downloading and re-hosting inbound media into the private `whatsapp-media` storage bucket), delivery-status receipts (updating `messages.status`), and template-approval events (`wa_templates`). `conversations.last_inbound_at` now tracks the 24h WhatsApp customer-service window (`isWithinWhatsAppWindow()` / `whatsAppWindowRemainingMs()` in `@fabble/shared`), enforced by the new `GET/POST /api/conversations/:id/messages` (free-form replies require an open window; otherwise an approved template via `{ template: { name, language, components } }` is required) and `GET /api/conversations` (inbox thread list), both gated by the `inbox.send` capability for sending. `WhatsAppClient` (send text/template, resolve + download media, validate credentials) now lives in `@fabble/shared` so both apps/web and apps/worker share it. And now the Unified Inbox UI (spec 6.5): an `/inbox` page with a conversation list (search, channel/status filters, unread badges, realtime updates via Supabase Realtime on `conversations`/`messages`), a message thread view showing inbound/outbound bubbles and internal notes, a composer that enforces the WhatsApp 24h window (free-form replies vs. an approved-template picker outside the window), and canned responses (`/api/canned-responses`, `wa_canned_responses` table) insertable into the composer. And now the WhatsApp template manager (spec 6.9): `Settings → Templates` mirrors the connected WABA's approved templates into `wa_templates` via `POST /api/wa-templates/sync`, showing name/language/category/body/variable count/approval status. And now ManyChat integration (spec 5.4): `Settings → Integrations` supports connecting a ManyChat account (API key + verification secret), `ManyChatClient` (`@fabble/shared`) wraps the subscriber/flow API, and two public inbound endpoints — `POST /api/inbound/manychat/lead` (creates/updates a customer + tags from an Instagram DM lead) and `POST /api/inbound/manychat/order` (creates a manual order from a DM checkout, channel `instagram_dm`) — both verify `X-Hub-Secret` against the stored secret. And now the Automations engine (spec 4.9 / 6.8): `automation_rules` (`trigger` → `conditions` jsonb → ordered `actions` jsonb) are evaluated by the worker's new `automations` queue whenever `order.created`, `order.confirmed`, `shipment.booked` (and, once their upstream detection lands in a later phase, `order.no_confirmation_24h`, `shipment.out_for_delivery`/`delivered`/`failed_attempt`, `cart.abandoned`) fire from `apps/web` (order create/confirm/bulk-status/book-courier and the ManyChat order endpoint) or the Shopify webhook handler (new orders only). Seven actions are supported — `send_wa_template`, `trigger_manychat_flow`, `add_tag`, `change_status`, `notify_team`, `create_task`, `wait` (pauses the rule and resumes via a delayed job) — implemented in `apps/worker/src/handlers/automations/actions.ts`, with every run logged to `automation_runs`. A nightly-ish (`*/30 * * * *`) scan enqueues `order.no_confirmation_24h` for orders still `new`/`confirming` >24h old, firing at most once per order. `/automations` (owner/manager edit, others read-only) lists rules with an active/inactive toggle, a JSON-based create/edit dialog (trigger dropdown + conditions/actions JSON), a run-log viewer, and delete — backed by `GET/POST /api/automations` and `GET/PATCH/DELETE /api/automations/:id` (+ `GET /api/automations/:id/runs`). Seven pre-built recipes from spec 6.8 are seeded inactive (`supabase/migrations/20250101001900_automation_recipes.sql`) for stores to review and enable; the `shipment.*`/`cart.abandoned` recipes won't fire until courier-tracking-poll and abandoned-cart detection are built. Phase 2 (Customer Engagement) is now complete. And now Meta Ads integration + True ROAS (spec 5.2 / 6.6): connecting **meta_ads** under Settings → Integrations starts an OAuth flow (`/api/integrations/meta_ads/connect` → Facebook Login for Business → `/api/integrations/meta_ads/callback`), exchanges the code for a long-lived token, lists the user's ad accounts and stores the chosen one's id/name as the connected account; `MetaAdsClient` (`apps/web/src/lib/meta/client.ts`) wraps the Graph API (campaigns, daily insights, pause/resume a campaign, update `daily_budget`). The worker's `insights-sync` job (every 3h, `meta-insights-scan` repeatable job) upserts `campaigns` and `ad_insights_daily` (`UNIQUE (date, level, meta_object_id)`), and a daily `meta-token-refresh-scan` refreshes tokens nearing expiry. `/ads` (spec 6.6) shows per-campaign spend, CTR, CPM, purchases/purchase value alongside **DELIVERED revenue** attributed via `orders.attribution` (utm_source/utm_campaign/ad_id/fb_campaign_id, parsed from Shopify `note_attributes`/`landing_site`) minus returned-order COGS, computing **True ROAS = delivered revenue / spend**; owners/managers (`ads.write`) can pause/resume a campaign or edit its daily budget directly from the table, and "Sync now" enqueues an immediate `insights-sync`. And now a PostEx courier adapter + courier abstraction (spec 5.5.2 / 6.7): `PostExClient` (`packages/couriers/src/postex.ts`) wraps PostEx's Merchant API (`POST /v3/create-order`, `GET /v1/track-order/:cn`, token-header auth) with `normalizePostExStatus()` mapping PostEx's raw status strings to the shared `ShipmentStatus` enum; `packages/couriers/src/booking.ts` provides `bookCourierShipment(supabase, courier, input)`, a unified dispatcher over Leopards and PostEx (`CourierUnavailableError`/`UnknownCityError`) used by `/api/orders/:id/book-courier`, `/api/orders/bulk/book` and `/api/shipments/:id/track` — the "Book courier" dialogs on `/orders/:id` and the bulk action bar now have a Leopards/PostEx picker. `/courier` gained a **Performance** tab (spec 6.7): per-courier, per-city delivery success rate, return rate and average delivery days over the last 90 days, computed from shipments that reached a terminal status (`delivered`/`returned`/`lost`). And now abandoned-cart detection + recovery (spec 5.6 #3 / 6.8 recipe 7): the worker's Shopify `checkouts/create`/`checkouts/update` handler upserts each checkout into the new `public.checkouts` table (email/phone, line items, total, attribution, `abandoned_checkout_url`, and Shopify's own `completed_at`/`updated_at`), matching `customer_id` by phone when possible; a `cart-abandoned-scan` repeatable job (every 15 minutes) finds checkouts with `completed_at IS NULL`, `recovery_sent_at IS NULL`, an email or phone, and `shopify_updated_at` >2h old, fires `cart.abandoned` for each, and stamps `recovery_sent_at` so it fires at most once. `loadAutomationContext` now builds a context (`phone`, `customer_name`, `total`, `checkout_url`, ...) for `cart.abandoned`, so recipe 7 ("Abandoned checkout reminder", seeded inactive — send the `abandoned_cart` WhatsApp template 2h after abandonment) is fully wired and can be enabled from `/automations`. **Accept criteria met:** the Dashboard and `/ads` show per-campaign spend vs. DELIVERED revenue with True ROAS; owners/managers can pause a losing campaign from `/ads`; `/courier`'s COD Reconciliation tab matches courier statements against `shipments.cod_settled`. Phase 3 (Marketing Intelligence) is now complete. And now TCS + Trax courier adapters (spec 5.5.3, Phase 4): `TCSClient` (`packages/couriers/src/tcs.ts`, OAuth2 client-credentials token exchange + booking/tracking) and `TraxClient` (`packages/couriers/src/trax.ts`, API-key auth), each with a `normalizeTCSStatus()`/`normalizeTraxStatus()` mapping onto the shared `ShipmentStatus` enum; `bookCourierShipment`'s dispatcher and `/api/shipments/:id/track` now cover all four couriers, and the Leopards/PostEx/TCS/Trax picker appears on both the single-order and bulk "Book courier" dialogs. And now `.xlsx` exports (spec 11, Phase 4): `GET /api/orders/export`, `GET /api/customers/export` (both honoring the current list's filters) and `GET /api/inventory/export` (flattened variant × location matrix) stream a generated workbook via `exceljs` (`apps/web/src/lib/xlsx.ts`); an "Export" button on `/orders`, `/customers` and `/inventory` links to the relevant endpoint with the active filters. And now the daily WhatsApp summary (spec 11, Phase 4): a new `daily-summary` repeatable job on the `automations` queue (`DAILY_SUMMARY_CRON`, 17:00 UTC / 22:00 PKT) sends a text recap of the last 24h — new orders + revenue, delivered orders, pending confirmations, in-transit shipments and low-stock variant count — to the WhatsApp number set as the new optional "Daily summary recipient" field on the WhatsApp integration (`summary_recipient_phone`); no-ops with a log line if WhatsApp isn't connected or no recipient is configured. And now Settings → System Health (spec 11, Phase 4): an owner-only `/settings/system-health` page shows every provider's connection status/last sync/last error (`listIntegrations`), a dedicated courier-connectivity table for Leopards/PostEx/TCS/Trax, and the webhook dead-letter queue (`webhook_events` rows with `status = 'failed'`, most recent 50) — surfacing spec 10's dead-letter list and spec 13.2's reconcile backstop in the UI for the first time. And now a starter Roman Urdu canned-response library (spec 6.5, Phase 4): `supabase/migrations/20250101002100_canned_responses_seed.sql` seeds `canned_responses` with nine English/Roman Urdu pairs (order confirmation, COD reminder, shipping/tracking update, delivery-delay apology, return/refund, out-of-stock, payment received, greeting, cancellation) immediately available in the `/inbox` composer's canned-response picker. And now a mobile-responsive pass (spec 11, Phase 4): the app shell (`AppShell`) collapses the sidebar into a hamburger-triggered slide-over drawer below the `lg` breakpoint, with a mobile top bar carrying the Fabble CRM logo; `/inbox` now stacks into a single pane on mobile (conversation list ⇄ thread view, with a back button in the thread header), only showing the desktop three-pane layout (list + thread + customer panel) at `lg+`. Phase 4 (Polish) in progress.

## Tech stack

- **Web:** Next.js 14 (App Router), React, TypeScript, Tailwind CSS, shadcn/ui, Recharts
- **Backend:** Next.js API routes (inside the web app)
- **Worker:** Node.js + TypeScript + BullMQ + Redis (separate deployable service)
- **Database:** PostgreSQL via Supabase (`@supabase/supabase-js` + `@supabase/ssr`)

## Repo structure

```
apps/
  web/              Next.js 14 App Router app (UI + API routes)
  worker/           Background job service (BullMQ + Redis)
packages/
  shared/           Shared TypeScript types & constants (@fabble/shared)
supabase/           Database: config, SQL migrations, seed data
package.json        npm workspaces root
tsconfig.base.json  Shared TypeScript base config
.env.example        All required environment variables
```

### apps/web

Placeholder routes for each module: `/` (Dashboard), `/orders`, `/customers`, `/inventory`, `/inbox`, `/ads`, `/courier`, `/automations`, `/settings`. `/settings/team` (role management) and `/settings/integrations` (credential vault, see below) are implemented. Supabase client factories live in `src/lib/supabase/` (browser, server, and service-role admin clients).

## Auth & roles

Supabase email/password auth with four roles (`owner`, `manager`, `agent`, `viewer`) and the capability matrix from the spec in `packages/shared/src/rbac.ts` (`can(role, capability)`), enforced in three layers: RLS policies, API guards (`requireRole` in `apps/web/src/lib/api-auth.ts`, errors as `{ error: { code, message } }`), and UI hiding.

- **First user becomes owner.** A DB trigger (`..._profile_on_signup.sql`) creates a `profiles` row for every new auth user — the first signup is `owner`, everyone after starts as `viewer`.
- **No email invites.** Teammates self-signup at `/signup`; the owner then assigns roles and can deactivate accounts at `/settings/team` (owner-only).
- **Route map:** `(auth)` group: `/login`, `/signup` (public). `(app)` group (session required, enforced by `src/middleware.ts` + the protected layout): `/` and all module pages; `/settings` (incl. `/settings/team`) is hidden from non-owners. Public API paths: `/api/webhooks/*`, `/api/inbound/*` (signature-verified receivers). `GET /api/me` returns the caller's profile.

### apps/worker

Registers BullMQ queues/workers: `webhook-ingest`, `sync-jobs`, `automations`, `message-send`, `courier-tracking-poll`. `message-send` and `courier-tracking-poll` are still console.log placeholders.

**`automations` processing (spec 4.9 / 6.8):** `src/handlers/automations/index.ts` handles two job shapes — a fresh `AutomationTriggerJob { trigger, entityId }` (loads the entity's flat `AutomationContext` via `context.ts`, finds every active `automation_rules` row for that trigger whose `conditions` match via `matchesAutomationConditions`, and runs each rule's `actions` from index 0) and a resumed job `{ trigger, entityId, ruleId, actionIndex }` (re-runs one rule's remaining actions, used by `wait`). `runRuleActions` executes actions in order via `actions.ts`'s `runAutomationAction`; a `wait` action enqueues a delayed resume job and stops, anything else throwing aborts the rule and logs `status: 'failed'` to `automation_runs` with the error. A separate job kind `{ kind: 'automation-no-confirmation-scan' }` — a `*/30 * * * *` repeatable job registered at startup — finds orders `new`/`confirming` for >24h that haven't already fired `order.no_confirmation_24h` and enqueues that trigger for each.

**`webhook-ingest` processing (spec 9.3 / 10):** for each job (`{ webhookEventId, provider, topic }`), the worker loads the `webhook_events` row via its service-role Supabase client (`src/supabase.ts`, `getServiceClient()`), skips it if already `processed` (idempotent — duplicate deliveries/redeliveries are no-ops), marks it `processing`, dispatches by `provider`/`topic` (`src/handlers/index.ts` → `src/handlers/shopify/`), then marks `processed` (with `processed_at`) on success or `failed` (with `error`) and rethrows on failure so BullMQ retries.

Shopify topic → handler map (`src/handlers/shopify/index.ts`):

| Topic | Handler | Behaviour |
|---|---|---|
| `orders/create`, `orders/updated` | `orders.ts` `upsertOrderFromShopify` | Resolves/creates the customer (`upsertCustomerByIdentity`), upserts the order + replaces `order_items`, applies cancellation if `cancelled_at` is present, writes `order_timeline`. New orders are inserted with `status: 'new'`; an existing order's Hub-managed `status` is **never** regressed by a webhook sync. |
| `orders/cancelled` | `orders.ts` `handleOrderCancelled` | Same as above (cancellation payloads carry the full order), then applies the cancellation. |
| `customers/create`, `customers/update` | `customers.ts` | Identity-merges the customer via `upsertCustomerByIdentity`. |
| `products/create`, `products/update` | `products.ts` | Upserts `products` by `shopify_product_id` and each `variants` row by `shopify_variant_id`, capturing `shopify_inventory_item_id` for inventory mapping. |
| `inventory_levels/update` | `inventory.ts` | Maps `inventory_item_id` → `variants.shopify_inventory_item_id` and `location_id` → `locations.shopify_location_id`, then upserts `inventory_levels.available`. Logs and skips (no error/retry) if either side hasn't been synced yet. |
| `checkouts/create`, `checkouts/update` | `misc.ts` `upsertCheckoutFromShopify` | Upserts `checkouts` (email/phone, line items, total, attribution, `abandoned_checkout_url`, `completed_at`), matching `customer_id` by phone — feeds the `cart-abandoned-scan` job (spec 5.6 #3 / 6.8 recipe 7). |
| `fulfillments/create`, `fulfillments/update` | `misc.ts` `applyFulfillmentUpdateFromShopify` | Writes a `order_timeline` `fulfillment_updated` event if the order has been synced; logs and skips otherwise. |
| `app/uninstalled` | `misc.ts` `handleAppUninstalled` | Sets the `shopify` integration row to `status: 'disconnected'`. |
| anything else | `index.ts` default | Logs a warning and returns — marked `processed`, not dead-lettered. |

**Retry/backoff:** the receiver enqueues with `WEBHOOK_INGEST_JOB_OPTIONS` (`packages/shared/src/jobs.ts`) — up to 5 attempts with delays 1m → 5m → 30m → 2h, registered on the `webhook-ingest` `Worker` via a custom `settings.backoffStrategy`. After the final attempt the job stays in BullMQ's failed set (the dead-letter queue surfaced in Settings → System Health) and `webhook_events.status` is `failed` with the error message recorded.

**`sync-jobs` processing (spec 5C / 13.2)** — `src/handlers/shopify/backfill.ts`, dispatched from `src/workers.ts`:

| Job | Payload | Trigger | Behaviour |
|---|---|---|---|
| `<provider>:backfill` | `SyncJob { provider, integrationId, mode: 'backfill' }` | Enqueued automatically right after a successful Shopify OAuth connect, and on every `POST /api/integrations/shopify/sync` ("Sync now") | `runShopifyBackfill`: paginates `/products.json` and `/customers.json` (reusing the webhook upsert handlers `upsertProductFromShopify`/`upsertCustomerFromShopify`), then `/orders.json?status=any&created_at_min=<now-90d>` (reusing `upsertOrderFromShopify`), then maps every Shopify location into `locations` and imports current `/inventory_levels.json` per location (reusing `applyInventoryLevelFromShopify`). |
| `<provider>:reconcile` | `SyncJob { provider, integrationId, mode: 'reconcile' }` | Enqueued by the nightly `reconcile-scan` job for every `integrations` row with `status: 'connected'` | `runShopifyReconcile`: re-syncs orders with `updated_at_min=<now-2d>` and refreshes inventory levels — the backstop for any webhook that was missed or permanently failed (spec 13.2). |
| `reconcile-scan` | `{ kind: 'reconcile-scan' }` | A `Queue.upsertJobScheduler` repeatable job, cron `0 2 * * *` (02:00 daily), registered once at worker startup (`src/index.ts`) | Queries `integrations` for connected, sync-capable providers (currently `shopify`) and enqueues a `<provider>:reconcile` job for each. |

Both `SyncJob` modes load the provider's credentials via `getShopifyClient()` — decrypts `integrations.credentials_encrypted` with `decryptCredentials()` + `getEncryptionKeyFromEnv()` (the same AES-256-GCM vault as the OAuth callback) and builds a `ShopifyAdminClient`. Pagination follows the `Link: <...>; rel="next"` response header via `ShopifyAdminClient.paginate()` (`packages/shared/src/shopify.ts`). Job options (`SYNC_JOB_OPTIONS`, `packages/shared/src/jobs.ts`): 3 attempts, exponential backoff from 1 minute.

### packages/shared

Shared enums and types used by both apps: `OrderStatus`, `ShipmentStatus`, `PaymentMethod`, `Order`, `Customer`, `Shipment`, queue name constants, etc. — plus the integration provider registry (`src/integrations.ts`), the credential vault crypto helpers (`src/crypto.ts`, unit-tested via `npm test --workspace=@fabble/shared`), the `ShopifyAdminClient` REST/GraphQL/pagination wrapper (`src/shopify.ts`), and the job contracts (`src/jobs.ts`: `WebhookIngestJob`, `SyncJob`, `SyncQueueJob`, job-option constants).

## Integrations framework

Settings → Integrations (owner-only, `integrations.manage`) shows a card per provider — Shopify, Meta Ads, WhatsApp, ManyChat, Leopards, TCS, PostEx, Trax, Website — with connection status, connected account, last sync time and Connect / Reconnect / Disconnect / Sync actions. Key/token providers connect through a generic credential dialog; **shopify** connects through the OAuth flow below; **meta_ads** OAuth ships in a later step (its connect endpoint currently answers `501 NOT_IMPLEMENTED`).

### Shopify OAuth (spec §5.1)

Connecting Shopify is a redirect flow, not a credential form:

1. The Shopify card opens a dialog asking for the shop domain (`spunkstore.myshopify.com`; a bare `spunkstore` is normalized). `POST /api/integrations/shopify/connect` validates the domain, drops a **signed httpOnly `state` cookie** (HMAC-SHA256 nonce + shop + 10-min expiry, keyed with `SHOPIFY_API_SECRET`) and returns the authorize URL with the spec's 12 scopes; the browser is redirected to Shopify's consent screen.
2. `GET /api/integrations/shopify/callback` verifies the `state` against the cookie (CSRF), verifies the **`hmac` query param** (HMAC-SHA256 of the sorted query string minus `hmac`), exchanges the `code` for a permanent access token, encrypts it (AES-256-GCM vault) and upserts the `integrations` row (`external_account_id` = shop domain, granted scopes recorded) with an audit-log entry.
3. **Webhooks are registered automatically on connect** — all spec §5.1 topics (`orders/create|updated|cancelled`, `checkouts/create|update`, `products/create|update`, `inventory_levels/update`, `customers/create|update`, `fulfillments/update`, `app/uninstalled`) pointing at `{APP_URL}/api/webhooks/shopify` via REST `POST /admin/api/2024-10/webhooks.json`. Registration failures never break the connection — they are recorded in `integrations.last_error` and shown on the card.
4. **The initial backfill is enqueued automatically on connect** (spec 5C) — a `shopify:backfill` `sync-jobs` job (products, customers, last 90 days of orders, inventory). Enqueue failures (e.g. Redis hiccup) are logged but never break the connection; the owner can retry via "Sync now".

Supporting modules: `apps/web/src/lib/shopify/` (`oauth.ts`, `register-webhooks.ts`, `client.ts` — re-export shim for `ShopifyAdminClient`), `packages/shared/src/shopify.ts` (`ShopifyAdminClient` — authenticated REST/GraphQL wrapper with `Link`-header pagination via `paginate()`, shared by the web app's OAuth/webhook registration and the worker's webhook handlers + backfill/reconcile), `packages/shared/src/phone.ts` (`normalizePhone()` → E.164 `+923XXXXXXXXX`, spec note 13.1, unit-tested), and `apps/web/src/lib/identity.ts` (`upsertCustomerByIdentity(supabase, identity)` — phone-is-master-key merge per spec §4.3; takes any Supabase client so the worker can pass its own service-role client). Requires `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` and `APP_URL` in the environment.

### Credential encryption (spec §9.1)

Credentials are JSON objects encrypted with **AES-256-GCM** (`packages/shared/src/crypto.ts`) and stored in the `integrations.credentials_encrypted` bytea column. The key comes from the `CREDENTIALS_ENC_KEY` env var (32-byte hex; generate with `openssl rand -hex 32`). Envelope format (version 1):

| Bytes | Content |
|---|---|
| 0 | version marker (`0x01`) |
| 1–12 | IV — 12 random bytes, unique per encryption call |
| 13–28 | GCM auth tag (16 bytes) |
| 29… | ciphertext (AES-256-GCM over the UTF-8 JSON plaintext) |

Encryption/decryption happens only in the API/worker runtime; neither plaintext nor ciphertext is ever sent to the client (list endpoints select a safe column list that excludes `credentials_encrypted`). Disconnecting wipes the secrets by overwriting the column with an encrypted empty object (the column is `NOT NULL`).

### API endpoints (owner-only, errors as `{ error: { code, message } }`)

```
GET  /api/integrations                       all 9 providers + statuses (rows
                                             missing in DB are synthesized as
                                             "disconnected")
POST /api/integrations/:provider/connect     body: { credentials: {…}, external_account_id? }
                                             zod-validated against the provider's
                                             field config; encrypts + upserts;
                                             shopify: body { shop_domain } → { redirect_url }
                                             (OAuth initiation); 501 for meta_ads
GET  /api/integrations/shopify/callback      OAuth callback: state + hmac verification,
                                             token exchange, encrypted upsert, webhook
                                             registration, redirect to /settings/integrations
POST /api/integrations/:provider/disconnect  status=disconnected + credential wipe
POST /api/integrations/:provider/sync        manual sync trigger: validates the
                                             provider is connected, bumps
                                             last_sync_at, and (for sync-capable
                                             providers — currently shopify)
                                             enqueues a `<provider>:backfill`
                                             sync-jobs job
```

Connect and disconnect write `integration.connected` / `integration.disconnected` audit-log entries (snapshots never include credentials).

### Adding a new key/token provider

Add a row to `PROVIDER_CONFIG` in `packages/shared/src/integrations.ts` (display name, description, `authType: "api_key" | "token"`, and the `fields` the Connect form should collect — `secret: false` renders a plain text input instead of a password input). The Connect dialog, the connect endpoint's zod validation, and encryption all derive from that map. (New provider values also require extending the `provider` CHECK constraint in the `integrations` migration.)

## Database

The schema lives in `supabase/` as plain SQL migrations (Supabase CLI format, `YYYYMMDDHHMMSS_description.sql`), applied in order:

| Migration | Contents |
|---|---|
| `..._extensions_and_helpers` | pgcrypto, `set_updated_at()` trigger function |
| `..._profiles_audit_log` | `profiles` (role: owner/manager/agent/viewer), append-only `audit_log`, RBAC helper functions (`current_user_role()`, `has_role()`, `is_active_user()`) |
| `..._integrations_webhook_events` | Credential vault (`credentials_encrypted` bytea, AES-256-GCM) + raw webhook log with `UNIQUE (provider, external_id)` idempotency guard |
| `..._customers` | CRM core; phone (E.164) is the master identity key (partial unique index) |
| `..._catalog_inventory` | `products`, `variants`, `locations`, `inventory_levels` (`UNIQUE (variant_id, location_id)`), append-only `inventory_movements` |
| `..._orders` | `orders` (full COD status machine), `order_items`, append-only `order_timeline` |
| `..._shipments` | Courier shipments incl. COD settlement fields + trigger guard restricting settlement marking to owner/manager |
| `..._conversations_messages` | Unified inbox; `UNIQUE (channel, external_thread_id)` and `messages.external_message_id` for idempotent webhook upserts |
| `..._marketing` | `ad_accounts`, `campaigns`, `ad_insights_daily` (`UNIQUE (date, level, meta_object_id)`), `manychat_flows`, `wa_templates` |
| `..._automations` | `automation_rules`, append-only `automation_runs` |
| `..._rls_policies` | All RLS policies (spec §7 capability matrix) + realtime publication for `orders`/`conversations`/`messages` |
| `..._variant_inventory_item_id` | `variants.shopify_inventory_item_id` (partial unique index) — maps `inventory_levels/update` webhooks to variants |
| `..._locations_shopify_location_id` | `locations.shopify_location_id` (partial unique index) — lets the 5C backfill/reconcile upsert locations and map `inventory_levels/update` to them |
| `..._checkouts` | `checkouts` (Shopify `checkouts/create|update`, `UNIQUE shopify_checkout_id`) — feeds the `cart-abandoned-scan` job (spec 5.6 #3 / 6.8 recipe 7) |

Conventions: every table has `id uuid` PK + `created_at`/`updated_at timestamptz` (append-only logs have `created_at` only), money columns are `numeric(12,2)` (PKR), and **RLS is enabled on every table**. Reads are open to any active profile; writes are role-gated via `public.has_role(...)` (agents: orders/inbox/shipments; managers: inventory/ads/automations/COD settlement; owner: integrations/team). The worker uses the service-role key, which bypasses RLS.

With the [Supabase CLI](https://supabase.com/docs/guides/local-development) installed:

```bash
supabase start     # local stack (applies migrations + supabase/seed.sql)
supabase db reset  # re-apply from scratch
supabase db push   # apply migrations to a linked remote project
```

**No command line / no Supabase CLI?** [`supabase/combined-schema-for-manual-setup.sql`](supabase/combined-schema-for-manual-setup.sql) is every migration concatenated into one file — open a new Supabase project's **SQL Editor**, paste its contents, and click **Run** once to set up the entire schema. (It's a generated snapshot of `supabase/migrations/`, which stays the source of truth going forward.)

## Setup

Requirements: Node.js >= 18.17, npm >= 9. Redis is needed at runtime for the worker; Supabase credentials are needed once DB features land.

```bash
# 1. Install dependencies (all workspaces)
npm install

# 2. Configure environment
cp .env.example .env
# fill in real values

# 3. Run the web app (http://localhost:3000)
npm run dev:web

# 4. Run the worker (requires Redis at REDIS_URL)
npm run dev:worker
```

### Other commands

```bash
npm run build          # build shared, web and worker
npm run build:web      # build only the Next.js app
npm run build:worker   # compile only the worker
npm run typecheck      # typecheck all workspaces
```

## Environment variables

See [.env.example](.env.example) for the full list: `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `REDIS_URL` (Upstash `rediss://` in every deployed environment), `CREDENTIALS_ENC_KEY`, `APP_URL`, `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `META_APP_ID`, `META_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `HUB_INBOUND_SECRET`, and the optional AWS S3 object-storage backend (`AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_S3_BUCKET`, `AWS_S3_PUBLIC_URL`, `AWS_S3_ENDPOINT`).

### Backing services

- **Supabase** — Postgres, GoTrue auth, PostgREST, and (for the private `whatsapp-media` bucket) Storage. `apps/web/src/lib/supabase/{client,server}.ts` build the browser/server/admin clients; `apps/worker/src/supabase.ts` builds the worker's service-role client.
- **Upstash (Redis)** — the `REDIS_URL` shared by BullMQ (both apps) and the rate limiter. Use Upstash's `rediss://` TLS connection string in every deployed environment; `packages/shared/src/redis.ts` builds ioredis connection options tuned for it (idle-connection drops, IPv6 DNS flakiness) and every Redis call site in the repo uses it.
- **AWS S3** *(optional)* — set `AWS_S3_BUCKET` + `AWS_REGION` to store Settings → Branding's logo/background uploads in S3 instead of Supabase Storage (`apps/web/src/lib/aws/s3.ts`). Everything else in the app is unaffected either way.

`GET /api/ready` and Settings → System Health both run live connectivity checks (not just "env var present") against all three.

## Database migrations

All schema changes live in [`supabase/migrations`](supabase/migrations) and are applied to production automatically by the Supabase GitHub integration on push to this branch (project ref `xkxvmfhicojwjgyrfxpb`).
