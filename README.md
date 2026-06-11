# Fabble CRM

Ecommerce Operations Hub for a D2C brand in Pakistan. A single place to manage orders, customers (CRM), inventory, a unified messaging inbox (WhatsApp / Instagram / Facebook), Meta Ads insights, courier bookings & tracking, and automations.

> **Status:** Step 5B — Shopify webhook receiver + worker processing. Monorepo scaffolding, the full Postgres/Supabase schema (RLS on everything), Supabase email/password auth with role-based access, the Settings → Integrations framework (AES-256-GCM credential vault + provider registry + connect/disconnect API), the Shopify OAuth flow (connect → consent → callback → encrypted token + webhook registration), the `normalizePhone()` utility and the phone-first identity-resolution helper, and now the `/api/webhooks/shopify` receiver plus the worker's `webhook-ingest` queue processing for orders, customers, products/variants, inventory levels, fulfillments, checkouts and app uninstall. The Shopify backfill (5C) lands next.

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

Registers BullMQ queues/workers: `webhook-ingest`, `sync-jobs` (cron-based), `message-send`, `courier-tracking-poll`. `sync-jobs`, `message-send` and `courier-tracking-poll` are still console.log placeholders.

**`webhook-ingest` processing (spec 9.3 / 10):** for each job (`{ webhookEventId, provider, topic }`), the worker loads the `webhook_events` row via its service-role Supabase client (`src/supabase.ts`, `getServiceClient()`), skips it if already `processed` (idempotent — duplicate deliveries/redeliveries are no-ops), marks it `processing`, dispatches by `provider`/`topic` (`src/handlers/index.ts` → `src/handlers/shopify/`), then marks `processed` (with `processed_at`) on success or `failed` (with `error`) and rethrows on failure so BullMQ retries.

Shopify topic → handler map (`src/handlers/shopify/index.ts`):

| Topic | Handler | Behaviour |
|---|---|---|
| `orders/create`, `orders/updated` | `orders.ts` `upsertOrderFromShopify` | Resolves/creates the customer (`upsertCustomerByIdentity`), upserts the order + replaces `order_items`, applies cancellation if `cancelled_at` is present, writes `order_timeline`. New orders are inserted with `status: 'new'`; an existing order's Hub-managed `status` is **never** regressed by a webhook sync. |
| `orders/cancelled` | `orders.ts` `handleOrderCancelled` | Same as above (cancellation payloads carry the full order), then applies the cancellation. |
| `customers/create`, `customers/update` | `customers.ts` | Identity-merges the customer via `upsertCustomerByIdentity`. |
| `products/create`, `products/update` | `products.ts` | Upserts `products` by `shopify_product_id` and each `variants` row by `shopify_variant_id`, capturing `shopify_inventory_item_id` for inventory mapping. |
| `inventory_levels/update` | `inventory.ts` | Maps `inventory_item_id` → `variants.shopify_inventory_item_id` and `location_id` → `locations.shopify_location_id`, then upserts `inventory_levels.available`. Logs and skips (no error/retry) if either side hasn't been synced yet. |
| `checkouts/create`, `checkouts/update` | `misc.ts` `logCheckout` | No-op log (abandoned-checkout recovery is a later phase). |
| `fulfillments/create`, `fulfillments/update` | `misc.ts` `applyFulfillmentUpdateFromShopify` | Writes a `order_timeline` `fulfillment_updated` event if the order has been synced; logs and skips otherwise. |
| `app/uninstalled` | `misc.ts` `handleAppUninstalled` | Sets the `shopify` integration row to `status: 'disconnected'`. |
| anything else | `index.ts` default | Logs a warning and returns — marked `processed`, not dead-lettered. |

**Retry/backoff:** the receiver enqueues with `WEBHOOK_INGEST_JOB_OPTIONS` (`packages/shared/src/jobs.ts`) — up to 5 attempts with delays 1m → 5m → 30m → 2h, registered on the `webhook-ingest` `Worker` via a custom `settings.backoffStrategy`. After the final attempt the job stays in BullMQ's failed set (the dead-letter queue surfaced in Settings → System Health) and `webhook_events.status` is `failed` with the error message recorded.

### packages/shared

Shared enums and types used by both apps: `OrderStatus`, `ShipmentStatus`, `PaymentMethod`, `Order`, `Customer`, `Shipment`, queue name constants, etc. — plus the integration provider registry (`src/integrations.ts`) and the credential vault crypto helpers (`src/crypto.ts`, unit-tested via `npm test --workspace=@fabble/shared`).

## Integrations framework

Settings → Integrations (owner-only, `integrations.manage`) shows a card per provider — Shopify, Meta Ads, WhatsApp, ManyChat, Leopards, TCS, PostEx, Trax, Website — with connection status, connected account, last sync time and Connect / Reconnect / Disconnect / Sync actions. Key/token providers connect through a generic credential dialog; **shopify** connects through the OAuth flow below; **meta_ads** OAuth ships in a later step (its connect endpoint currently answers `501 NOT_IMPLEMENTED`).

### Shopify OAuth (spec §5.1)

Connecting Shopify is a redirect flow, not a credential form:

1. The Shopify card opens a dialog asking for the shop domain (`spunkstore.myshopify.com`; a bare `spunkstore` is normalized). `POST /api/integrations/shopify/connect` validates the domain, drops a **signed httpOnly `state` cookie** (HMAC-SHA256 nonce + shop + 10-min expiry, keyed with `SHOPIFY_API_SECRET`) and returns the authorize URL with the spec's 12 scopes; the browser is redirected to Shopify's consent screen.
2. `GET /api/integrations/shopify/callback` verifies the `state` against the cookie (CSRF), verifies the **`hmac` query param** (HMAC-SHA256 of the sorted query string minus `hmac`), exchanges the `code` for a permanent access token, encrypts it (AES-256-GCM vault) and upserts the `integrations` row (`external_account_id` = shop domain, granted scopes recorded) with an audit-log entry.
3. **Webhooks are registered automatically on connect** — all spec §5.1 topics (`orders/create|updated|cancelled`, `checkouts/create|update`, `products/create|update`, `inventory_levels/update`, `customers/create|update`, `fulfillments/update`, `app/uninstalled`) pointing at `{APP_URL}/api/webhooks/shopify` via REST `POST /admin/api/2024-10/webhooks.json`. Registration failures never break the connection — they are recorded in `integrations.last_error` and shown on the card. The `/api/webhooks/shopify` receiver itself ships in step 5B; the backfill (products, customers, 90d orders) in 5C.

Supporting modules: `apps/web/src/lib/shopify/` (`oauth.ts`, `client.ts` — small authenticated REST/GraphQL wrapper reused by 5B/5C, `register-webhooks.ts`), `packages/shared/src/phone.ts` (`normalizePhone()` → E.164 `+923XXXXXXXXX`, spec note 13.1, unit-tested), and `apps/web/src/lib/identity.ts` (`upsertCustomerByIdentity(supabase, identity)` — phone-is-master-key merge per spec §4.3; takes any Supabase client so the worker can pass its own service-role client). Requires `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` and `APP_URL` in the environment.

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
                                             provider is connected and bumps
                                             last_sync_at; worker sync jobs are a
                                             later step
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

Conventions: every table has `id uuid` PK + `created_at`/`updated_at timestamptz` (append-only logs have `created_at` only), money columns are `numeric(12,2)` (PKR), and **RLS is enabled on every table**. Reads are open to any active profile; writes are role-gated via `public.has_role(...)` (agents: orders/inbox/shipments; managers: inventory/ads/automations/COD settlement; owner: integrations/team). The worker uses the service-role key, which bypasses RLS.

With the [Supabase CLI](https://supabase.com/docs/guides/local-development) installed:

```bash
supabase start     # local stack (applies migrations + supabase/seed.sql)
supabase db reset  # re-apply from scratch
supabase db push   # apply migrations to a linked remote project
```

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

See [.env.example](.env.example) for the full list: `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `REDIS_URL`, `CREDENTIALS_ENC_KEY`, `APP_URL`, `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `META_APP_ID`, `META_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `HUB_INBOUND_SECRET`.
