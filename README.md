# Fabble CRM

Ecommerce Operations Hub for a D2C brand in Pakistan. A single place to manage orders, customers (CRM), inventory, a unified messaging inbox (WhatsApp / Instagram / Facebook), Meta Ads insights, courier bookings & tracking, and automations.

> **Status:** Step 4 — integrations credential vault. Monorepo scaffolding, the full Postgres/Supabase schema (RLS on everything), Supabase email/password auth with role-based access, and the Settings → Integrations framework (AES-256-GCM credential vault + provider registry + connect/disconnect API); per-provider OAuth flows, webhooks and sync jobs land in later steps.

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

Registers stub BullMQ queues/workers: `webhook-ingest`, `sync-jobs` (cron-based), `message-send`, `courier-tracking-poll`. Processors are console.log placeholders for now.

### packages/shared

Shared enums and types used by both apps: `OrderStatus`, `ShipmentStatus`, `PaymentMethod`, `Order`, `Customer`, `Shipment`, queue name constants, etc. — plus the integration provider registry (`src/integrations.ts`) and the credential vault crypto helpers (`src/crypto.ts`, unit-tested via `npm test --workspace=@fabble/shared`).

## Integrations framework

Settings → Integrations (owner-only, `integrations.manage`) shows a card per provider — Shopify, Meta Ads, WhatsApp, ManyChat, Leopards, TCS, PostEx, Trax, Website — with connection status, connected account, last sync time and Connect / Reconnect / Disconnect / Sync actions. Key/token providers connect through a generic credential dialog; **shopify** and **meta_ads** are OAuth 2.0 providers whose redirect flows ship in a later step (their connect endpoint currently answers `501 not_implemented`).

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
                                             501 for oauth2 providers (shopify, meta_ads)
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
