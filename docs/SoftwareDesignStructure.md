# Fabble CRM — Software Design Structure

The physical folder/package structure of the monorepo — what lives where,
and why it's split that way. Companion to
[`SoftwarePrinciples.md`](./SoftwarePrinciples.md) (the *why*) and
[`SolidPrinciples.md`](./SolidPrinciples.md) (the code-level patterns).

```mermaid
graph TD
    Root["fabble-crm/ (npm workspaces monorepo)"]

    Root --> Web["apps/web — @fabble/web\n(Next.js 14, App Router)"]
    Root --> Worker["apps/worker — @fabble/worker\n(BullMQ + Redis)"]
    Root --> Shared["packages/shared — @fabble/shared\n(framework-agnostic domain logic)"]
    Root --> Migrations["supabase/migrations\n(27 SQL files, schema + RLS)"]
    Root --> Docs["docs/\n(ERD, use-case, architecture)"]

    Web --> WebApp["src/app\nroutes"]
    Web --> WebComp["src/components\nUI"]
    Web --> WebLib["src/lib\nthin adapters"]
    Web --> WebMw["src/middleware.ts\nsession + auth gate"]

    WebApp --> Pages["(app)/*\nDashboard, Orders, Customers,\nInventory, Courier, Ads,\nInbox, Automations, Settings"]
    WebApp --> AuthPages["(auth)/*\nlogin, signup"]
    WebApp --> ApiRoutes["api/**\nREST route handlers"]
    ApiRoutes --> Webhooks["api/webhooks/*, api/inbound/*\nsignature-verified, public"]
    ApiRoutes --> Protected["all other api/**\nrequireRole() guarded"]

    WebComp --> UIKit["components/ui\nshadcn/ui primitives"]
    WebComp --> Layout["components/layout\nsidebar, app-shell, page-header"]
    WebComp --> CourierUI["components/couriers\nbooking widgets"]

    WebLib --> SupaClients["lib/supabase\nserver/client/admin factories"]
    WebLib --> CourierAdapters["packages/couriers/src\nleopards, postex, tcs, trax"]
    WebLib --> ChannelAdapters["lib/{shopify,whatsapp,meta,manychat}\nprovider-specific API clients"]
    WebLib --> ApiAuth["lib/api-auth.ts\nrequireRole() guard"]

    Worker --> WorkerQueues["src/queues.ts\njob queue definitions"]
    Worker --> WorkerHandlers["src/handlers/**\nshopify, whatsapp, meta,\nautomations"]
    Worker --> WorkerConn["src/connection.ts, supabase.ts\nRedis + service-role client"]

    Shared --> Domain["orders.ts, customers.ts, inventory.ts,\nshipments.ts, identity.ts, phone.ts"]
    Shared --> SharedRbac["rbac.ts\ncapability matrix"]
    Shared --> SharedCrypto["crypto.ts\ncredential encryption"]
    Shared --> SharedTypes["shopify.ts, whatsapp.ts, meta.ts,\nmanychat.ts — provider payload types"]

    Web -. imports .-> Shared
    Worker -. imports .-> Shared
    Web -. enqueues jobs .-> Worker
```

## Layer-by-layer breakdown

### `apps/web` — the Next.js app (`@fabble/web`)

| Folder | Responsibility |
|---|---|
| `src/app/(app)/*` | Authenticated pages — Dashboard, Orders, Customers, Inventory, Courier, Ads, Inbox, Automations, Settings. One folder per module, mirroring the sidebar nav. |
| `src/app/(auth)/*` | Login/signup pages, outside the authenticated shell. |
| `src/app/api/**` | REST route handlers. Mutating routes call `requireRole()` first; `api/webhooks/*` and `api/inbound/*` are signature-verified instead (public per `middleware.ts`). |
| `src/components/ui` | Generic shadcn/ui primitives (Button, Input, Dialog, …) — no business logic. |
| `src/components/layout` | App chrome: `sidebar.tsx`, `app-shell.tsx`, `page-header.tsx` — shared across every page. |
| `src/components/couriers` | Courier-booking UI widgets. |
| `src/lib/supabase` | Client factories (`server.ts`/`client.ts`/`admin.ts`) — the only place concrete Supabase clients are constructed. |
| `packages/couriers/src`, `src/lib/{shopify,whatsapp,meta,manychat}` | Thin per-provider adapters — translate provider-specific HTTP into `@fabble/shared` domain shapes. |
| `src/lib/api-auth.ts` | The API-layer RBAC guard (`requireRole()`), the second of the three RBAC enforcement layers. |
| `src/middleware.ts` | Refreshes the Supabase session cookie and gates unauthenticated access (the first thing every request hits). |

### `apps/worker` — background job processor (`@fabble/worker`)

| Folder | Responsibility |
|---|---|
| `src/queues.ts` | BullMQ queue definitions. |
| `src/handlers/{shopify,whatsapp,meta,automations}` | One handler set per external system/job type — backfills, template sync, ad insight pulls, automation rule execution. |
| `src/connection.ts`, `src/supabase.ts` | Redis connection and the worker's own service-role Supabase client (separate from the web app's, since it runs in a different process/trust boundary). |

### `packages/shared` — framework-agnostic domain logic (`@fabble/shared`)

| File | Responsibility |
|---|---|
| `orders.ts`, `customers.ts`, `inventory.ts`, `shipments.ts` | Core domain operations, importable by either app. |
| `identity.ts`, `phone.ts` | Customer identity resolution and E.164 normalization — the master-key merge logic. |
| `rbac.ts` | The capability matrix — single source of truth for "who can do what." |
| `crypto.ts` | AES-256-GCM credential encryption/decryption. |
| `shopify.ts`, `whatsapp.ts`, `meta.ts`, `manychat.ts` | Provider payload type definitions shared between the web adapter and the worker handler for that provider. |
| `jobs.ts`, `constants.ts` | Job name constants and shared config values, so web (enqueue) and worker (process) agree on job names without a string literal duplicated in two places. |

### `supabase/migrations` — schema as code

27 sequential SQL files: one CREATE-TABLE migration per domain
(`profiles_audit_log`, `customers`, `catalog_inventory`, `orders`,
`shipments`, `conversations_messages`, `marketing`, `automations`,
`checkouts`, `app_settings`, …) plus later `ALTER TABLE` migrations that
added columns without rewriting earlier files (e.g.
`products_variants_soft_delete`, `orders_soft_delete`,
`shipments_customer_shipper_fields`). See `docs/ERD.md` for the resulting
schema.

## Why split this way

- **`packages/shared` exists specifically so business rules don't fork
  between the request/response app and the background-job app.** Without
  it, "how do we merge a customer identity" or "what counts as
  inventory.adjust" would need to be kept in sync by hand across two
  codebases.
- **`lib/<provider>` folders are adapters, not domain logic** — they
  translate a specific external API's shape into `@fabble/shared` types
  and back. This is what makes `couriers/*` an Open/Closed extension point
  (see `SolidPrinciples.md`) instead of a growing if/else chain.
- **`api/webhooks` and `api/inbound` are physically separated** from the
  rest of `api/**` so the auth-gate exception (`middleware.ts`'s
  `PUBLIC_API_PREFIXES`) is a prefix check on a folder, not a per-route
  flag that could be forgotten on a new route.
