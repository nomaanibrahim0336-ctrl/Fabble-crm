# Fabble CRM — SOLID / OOP Principles in Code

Companion to [`SoftwarePrinciples.md`](./SoftwarePrinciples.md) (which
covers system-level architecture). This doc covers the lower-level
code-design principles, each with a concrete example from this repo —
not textbook definitions.

## S — Single Responsibility Principle

Each module in `packages/shared` owns exactly one concern and nothing
else: `phone.ts` only normalizes phone numbers, `identity.ts` only
resolves/merges customer identity, `crypto.ts` only encrypts/decrypts
credentials, `rbac.ts` only answers "can this role do this." None of them
know about HTTP, Next.js, or BullMQ — that's why the same file is reusable
verbatim from both `apps/web` and `apps/worker` (see
`packages/shared/src/identity.ts` header comment).

```ts
// packages/shared/src/identity.ts — one job: resolve/merge a customer
// identity from any channel. Doesn't touch routing, queues, or auth.
export async function resolveCustomerIdentity(
  client: SupabaseLikeClient,
  identity: CustomerIdentity,
): Promise<{ customerId: string; created: boolean }> { ... }
```

## O — Open/Closed Principle

`packages/couriers/src/` defines one `Courier` union type and one
`CourierBookingRequest`/`CourierBookingResult` shape; each courier
(`leopards.ts`, `postex.ts`, `tcs.ts`, `trax.ts`) implements that same
shape independently. `index.ts` dispatches to whichever one is connected.
**Adding a fifth courier means adding a new file — zero changes to the
booking flow, the API route, or the other three couriers.**

```ts
// packages/couriers/src/booking.ts
export type BookableCourier = Extract<Courier, "leopards" | "postex" | "tcs" | "trax">;
export const COURIER_DISPLAY_NAMES: Record<BookableCourier, string> = {
  leopards: "Leopards", postex: "PostEx", tcs: "TCS", trax: "Trax",
};
```

The same pattern repeats for inbound integrations
(`apps/web/src/lib/{shopify,whatsapp,meta,manychat}/`) and worker job
handlers (`apps/worker/src/handlers/{shopify,whatsapp,meta,automations}/`)
— one provider per file, dispatched by a shared `provider` discriminator
column (`integrations.provider`, `webhook_events.provider`).

## L — Liskov Substitution Principle

`SupabaseLikeClient` in `identity.ts` is a minimal structural interface
(`{ from(table: string): any }`). Both the browser/server `@supabase/ssr`
client and the worker's service-role `@supabase/supabase-js` client
satisfy it and are **interchangeable at every call site** — passing either
one preserves identical behavior, which is the substitution guarantee:

```ts
export interface SupabaseLikeClient {
  from(table: string): any;
}
```

`resolveCustomerIdentity(client, identity)` behaves identically regardless
of which concrete client `client` is, because it depends only on the
structural contract above, not a concrete class.

## I — Interface Segregation Principle

Callers depend only on the slice of the client they need.
`resolveCustomerIdentity` declares `SupabaseLikeClient` with a single
`.from()` method rather than requiring the full `SupabaseClient` type
(auth, storage, realtime, etc.) — a worker job calling this function isn't
forced to satisfy or mock an interface fifty times larger than what it
actually uses.

## D — Dependency Inversion Principle

`packages/shared` has **no dependency on `@supabase/supabase-js` or
`@supabase/ssr`** (confirmed by its own header comment: "this package does
not depend on @supabase/supabase-js"). The high-level domain logic
(`identity.ts`, `orders.ts`, `inventory.ts`) defines the abstraction
(`SupabaseLikeClient`) it needs; the low-level concrete clients
(`apps/web/src/lib/supabase/*`, `apps/worker/src/supabase.ts`) are
constructed in each app and **injected in** as a parameter — domain logic
depends on an interface it owns, not on a concrete database library.

The RBAC guard follows the same inversion: `apps/web/src/lib/api-auth.ts`'s
`requireRole()` depends on the `Capability`/`can()` abstraction exported
by `@fabble/shared`, not the other way around — `packages/shared` has
never heard of Next.js route handlers.

## Other OOP-adjacent patterns in use

| Pattern | Where |
|---|---|
| **Strategy** | `packages/couriers/src/*` — interchangeable booking strategies behind one shape |
| **Factory** | `lib/supabase/{server,client,admin}.ts` — `createServerClient()`/`createAdminClient()` construct the right client per context |
| **Guard clause / fail-fast** | `requireRole()` returns a discriminated `{ ok: true }` / `{ ok: false }` result instead of throwing, forcing every API route to handle both branches explicitly |
| **Domain error types** | `CourierUnavailableError`, `UnknownCityError` (`packages/couriers/src/booking.ts`) — typed failures instead of generic `Error`/string codes |
| **Discriminated union dispatch** | `provider` columns (`integrations.provider`, `webhook_events.provider`) and the `Capability`/`Role` string-literal unions in `rbac.ts` |

## Why this matters here specifically

Fabble integrates with 4+ couriers, 4+ marketing/messaging channels, and
Shopify — all volatile, frequently-changing external APIs. SRP +
OCP + DIP together mean: a courier's API changing, a new courier being
added, or a Supabase client detail changing never requires touching
`packages/shared`'s domain logic — only the one adapter file at the edge.
