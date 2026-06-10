# Fabble CRM

Ecommerce Operations Hub for a D2C brand in Pakistan. A single place to manage orders, customers (CRM), inventory, a unified messaging inbox (WhatsApp / Instagram / Facebook), Meta Ads insights, courier bookings & tracking, and automations.

> **Status:** Step 1 — project scaffolding. The app builds and runs with placeholder pages and stub background workers; no business logic yet.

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
package.json        npm workspaces root
tsconfig.base.json  Shared TypeScript base config
.env.example        All required environment variables
```

### apps/web

Placeholder routes for each module: `/` (Dashboard), `/orders`, `/customers`, `/inventory`, `/inbox`, `/ads`, `/courier`, `/automations`, `/settings` (+ `/settings/integrations`). Supabase client factories live in `src/lib/supabase/` (browser, server, and service-role admin clients).

### apps/worker

Registers stub BullMQ queues/workers: `webhook-ingest`, `sync-jobs` (cron-based), `message-send`, `courier-tracking-poll`. Processors are console.log placeholders for now.

### packages/shared

Shared enums and types used by both apps: `OrderStatus`, `ShipmentStatus`, `PaymentMethod`, `Order`, `Customer`, `Shipment`, queue name constants, etc.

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
