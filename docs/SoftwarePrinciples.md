# Fabble CRM — Software Architecture & Design Principles

How this codebase is actually organized and why, derived from the monorepo
layout, the RBAC matrix, and the job/queue wiring — not aspirational, this
is what's enforced in code today.

```mermaid
graph TB
    subgraph Clients["Clients"]
        Browser["Browser (Next.js UI)"]
        ExtAPI["External systems\n(Shopify / WhatsApp / Courier)"]
    end

    subgraph WebApp["apps/web — Next.js app (@fabble/web)"]
        UI["UI layer\nReact Server + Client Components"]
        API["API routes\napps/web/src/app/api/**"]
        Guard["requireRole() RBAC guard\nlib/api-auth.ts"]
        Webhooks["Webhook receivers\napi/webhooks/*, api/inbound/*\n(signature-verified, no RBAC)"]
    end

    subgraph Shared["packages/shared — @fabble/shared"]
        RBAC["rbac.ts\ncapability matrix (single source of truth)"]
        Domain["Domain logic\norders.ts, customers.ts, inventory.ts,\nshipments.ts, identity.ts, phone.ts ..."]
        Crypto["crypto.ts\ncredential encryption (AES-256-GCM)"]
    end

    subgraph Worker["apps/worker — BullMQ workers (@fabble/worker)"]
        Queues["queues.ts\njob queues"]
        Handlers["handlers/\nshopify, whatsapp, meta, automations"]
    end

    subgraph Data["Supabase / PostgreSQL"]
        RLS["Row-Level Security policies\n(RBAC enforcement layer 1)"]
        Tables["public schema\n26 tables, see ERD.md"]
        Auth["auth.users\nSupabase Auth"]
    end

    Browser --> UI
    UI --> API
    API --> Guard
    Guard --> RBAC
    Guard -->|authorized| Domain
    Domain --> Tables
    UI -.->|"hide/disable controls (RBAC layer 3)"| RBAC

    ExtAPI --> Webhooks
    Webhooks --> Domain
    Webhooks -->|enqueue job| Queues
    Queues --> Handlers
    Handlers --> Domain
    Handlers --> Crypto

    Tables --> RLS
    RLS --> Auth
```

## Core principles

### 1. RBAC enforced at three independent layers (defense in depth)

`packages/shared/src/rbac.ts` is the **single source of truth**: a
`CAPABILITY_MATRIX` mapping each of 13 capabilities (`view`,
`orders.write`, `team.manage`, …) to the roles allowed to perform it. Every
layer below reads from — or mirrors — that same matrix, so there is one
place to change a permission, not three:

1. **Database (Supabase RLS policies)** — even a leaked service key or a
   bug in the API layer can't bypass row-level security.
2. **API routes (`requireRole()` in `lib/api-auth.ts`)** — every mutating
   route checks a capability before touching domain logic, returning the
   spec's `{ error: { code, message } }` shape on `401`/`403`.
3. **UI** — controls for actions a role can't perform are hidden or
   disabled, so the failure mode a user actually sees is "no button," not
   a 403 toast.

External actors (Shopify, WhatsApp, couriers) skip this matrix entirely —
their webhooks are authenticated by **provider signature verification**
(`webhook_events.signature_valid`), a different trust model for a
different kind of caller.

### 2. Monorepo with one shared domain-logic package

`packages/shared` holds pure domain logic (`orders.ts`, `customers.ts`,
`inventory.ts`, `shipments.ts`, `identity.ts`, `phone.ts`, `rbac.ts`,
`crypto.ts`, provider-shape types for `shopify.ts`/`whatsapp.ts`/`meta.ts`/`manychat.ts`).
Both `apps/web` (request/response cycle) and `apps/worker` (background
jobs) import the **same** functions — phone normalization, identity
resolution, capability checks — so business rules can't drift between the
two runtimes. Neither app re-implements domain logic; they're both thin
shells around `@fabble/shared`.

### 3. Synchronous web tier, asynchronous worker tier

`apps/web` handles the request/response cycle: serve pages, validate and
persist a webhook payload, enqueue a job. `apps/worker` (BullMQ, Redis)
does everything that's slow, retryable, or rate-limited: Shopify
backfills, WhatsApp template sync, Meta Ads insight pulls, automation rule
execution (`handlers/{shopify,whatsapp,meta,automations}`). This keeps
webhook receivers fast (so providers don't retry/timeout them) and makes
expensive or flaky work safely retriable without blocking the UI.

### 4. Customer identity resolved around one master key

`phone` (E.164) is the single identity key customers are merged on
(`identity.ts`/`phone.ts` in `shared`). Shopify customer IDs, WhatsApp IDs,
Instagram/Facebook handles all attach to the same `customers` row instead
of creating duplicate identities per channel — this is a deliberate
design constraint, not an accident of the schema (see `ERD.md` notes).

### 5. Secrets never stored in plaintext

`integrations.credentials_encrypted` is `bytea`, written/read exclusively
through `crypto.ts` (AES-256-GCM). No route or handler touches a raw
OAuth token or API key outside that module.

### 6. Append-only audit trail for anything that changes state

`audit_log`, `order_timeline`, `inventory_movements`, and
`automation_runs` are insert-only ledgers (no `updated_at`) — every state
transition is a new row, not a mutated one, so "what happened and when" is
always reconstructable.

### 7. Soft deletes where auditability matters, hard deletes elsewhere

`orders`, `products`, and `variants` use `deleted_at` instead of `DELETE`
— financial/inventory history must survive a "delete." Everything else
(e.g. `order_items` via its parent's `CASCADE`) is hard-deleted, because
keeping it serves no audit purpose.

## Where to look for each principle in code

| Principle | File(s) |
|---|---|
| RBAC capability matrix | `packages/shared/src/rbac.ts` |
| API-layer RBAC guard | `apps/web/src/lib/api-auth.ts` |
| RLS policies | `supabase/migrations/20250101001000_rls_policies.sql` |
| Shared domain logic | `packages/shared/src/*.ts` |
| Background job handlers | `apps/worker/src/handlers/**` |
| Credential encryption | `packages/shared/src/crypto.ts` |
| Identity resolution | `packages/shared/src/identity.ts`, `phone.ts` |
| Full schema (soft deletes, ledgers) | `docs/ERD.md` |
