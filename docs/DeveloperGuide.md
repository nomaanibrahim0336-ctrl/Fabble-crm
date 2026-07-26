# Fabble CRM — Developer Guide

A single reference for understanding how this codebase is built, the
recurring patterns it relies on, concrete usage examples, and how to
**verify** that any of it actually works — with real, measured results
rather than assumptions.

This complements the existing docs rather than replacing them:

| Doc | What it's for |
|---|---|
| `README.md` | Full feature changelog — what's shipped, spec section by spec section |
| `docs/ERD.md` / `.png` / `.svg` | Entity-relationship diagram of every table |
| `docs/TechStack.md`, `SoftwareDesignStructure.md`, `SolidPrinciples.md` | High-level architecture/design-principle write-ups |
| `docs/LoadTestReport-2k.md`, `OmnichannelLoadTest-4k.md`, `LoadTestReport-3k-v2.md` | Measured concurrency/load results |
| **This file** | Patterns + code use-cases + how to reproduce results, in one place |

---

## 1. What this system is

Fabble CRM is an **ecommerce operations hub** for a D2C brand in Pakistan:
orders, CRM, inventory, a unified WhatsApp/Instagram/Facebook inbox, Meta
Ads insights, multi-courier booking/tracking, and an automation engine —
all COD-heavy (Cash on Delivery is the dominant payment method, which is
why order-status tracking and courier reconciliation are first-class).

## 2. Architecture at a glance

```
apps/
  web/              Next.js 14 App Router — UI pages + API routes (the "backend")
  worker/            Node.js + BullMQ + Redis — background job processor (separate deployable)
packages/
  shared/            @fabble/shared — types, enums, RPCs' TS wrappers, crypto, RBAC,
                      courier status normalizers, job contracts. Imported by BOTH apps.
supabase/
  migrations/        Every schema change, in order, as plain SQL (Supabase CLI format)
load-tests/          pgbench-driven concurrency test suite (this session's addition)
docs/                Architecture, ERD, and load-test result docs
```

**Why a separate worker.** Anything that (a) talks to a slow/unreliable
external API (Shopify, WhatsApp, couriers, Meta), (b) needs retries with
backoff, or (c) runs on a schedule (nightly reconcile, abandoned-cart
scan, daily WhatsApp summary) goes through BullMQ on the worker — never
inline in an API route's request/response cycle.

**Data flow for anything triggered externally** (a Shopify order, a
WhatsApp message, a courier status change):

```
external event → apps/web webhook receiver (signature-verified, public route)
              → INSERT into webhook_events (raw payload, idempotency key)
              → enqueue a BullMQ job (webhook-ingest queue)
              → apps/worker picks it up → dispatches to a handler
              → handler applies the real DB writes (idempotently)
              → webhook_events row marked processed/failed
```

## 3. Tech stack

- **Web:** Next.js 14 (App Router), React, TypeScript, Tailwind CSS, shadcn/ui, Recharts
- **API:** Next.js API routes (`apps/web/src/app/api/**/route.ts`) — no separate backend service
- **Worker:** Node.js + TypeScript + BullMQ + Redis
- **Database:** PostgreSQL via Supabase (`@supabase/supabase-js` + `@supabase/ssr`), Row-Level Security on every table

## 4. The three enforcement layers (read this before touching any route)

Every write path in this app is checked in **three independent layers** —
this is the single most important structural fact about the codebase:

1. **Postgres RLS policies** (`supabase/migrations/20250101001000_rls_policies.sql`) — the database itself refuses the query, even if application code is buggy or bypassed.
2. **API route guard** — `requireRole(capability)` in `apps/web/src/lib/api-auth.ts`.
3. **UI** — buttons/menu items hidden or disabled for roles that can't use them.

The worker uses the **service-role key**, which bypasses RLS — that's
intentional (it's trusted server-side code processing webhooks with no
user session to check), but it also means the worker's handlers are the
one place layer 1 doesn't apply, so they must be careful about what they
write.

### Pattern: the capability guard

```ts
// packages/shared/src/rbac.ts
export const CAPABILITIES = ["view", "orders.write", "orders.delete",
  "customers.write", "inbox.send", "inventory.adjust", /* … */] as const;
export type Capability = (typeof CAPABILITIES)[number];

const CAPABILITY_MATRIX: Record<Capability, readonly Role[]> = {
  view: ["owner", "manager", "agent", "viewer"],
  "orders.write": ["owner", "manager", "agent"],
  // …
};
export function can(role: Role, capability: Capability): boolean {
  return CAPABILITY_MATRIX[capability].includes(role);
}
```

```ts
// apps/web/src/lib/api-auth.ts
export async function requireRole(capability: Capability): Promise<RoleCheckResult> {
  const auth = await getCurrentProfile();
  if (!auth) return { ok: false, response: apiError(401, "UNAUTHENTICATED", "…") };
  if (!can(auth.profile.role, capability)) {
    return { ok: false, response: apiError(403, "FORBIDDEN", `Your role (${auth.profile.role}) is not allowed to perform '${capability}'.`) };
  }
  return { ok: true, auth };
}
```

**Use case — every API route starts the same way:**

```ts
// apps/web/src/app/api/orders/[id]/book-courier/route.ts
export async function POST(request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;   // 401 or 403, already-formatted
  // check.auth.user, check.auth.profile.role are now available
  …
}
```

**To add a new permission:** add one entry to `CAPABILITIES` +
`CAPABILITY_MATRIX` in `packages/shared/src/rbac.ts`, call
`requireRole("your.capability")` in the route, and add a matching RLS
policy in a new migration — all three layers, every time. Adding it in
only one or two layers is a real security gap, not a shortcut.

**Result check:** `npm run typecheck` will fail immediately if a route
passes a capability string that isn't in `CAPABILITIES` — it's a literal
union type, not a free-form string.

---

## 5. Core patterns

These are the recurring shapes worth recognizing before writing new code
— most bugs this session fixed (and most of the load-test suite) exist
specifically to validate these.

### 5.1 Phone-first identity resolution

**Problem:** a customer can arrive from five different channels (Shopify
checkout, WhatsApp message, ManyChat DM, a courier consignee, a manual
order) using five different identifiers, and must always collapse to
**one** `customers` row — this is spec 4.3, marked CRITICAL in the code
for a reason: get it wrong and COD risk scoring, order history, and LTV
all silently fragment across duplicate customers.

**Pattern:** normalize phone to E.164 as the master key; look up by
phone first, then by each channel-specific id; on a miss, insert via an
**atomic upsert RPC** (not lookup-then-insert) so concurrent first
contacts from the same number can't race into a duplicate-key error.

```ts
// packages/shared/src/identity.ts
export async function upsertCustomerByIdentity(
  supabase: SupabaseLikeClient,
  identity: CustomerIdentity,
): Promise<string> {
  const phone = normalizePhone(identity.phone ?? identity.wa_id ?? "");
  let existing = phone ? await findBy(supabase, "phone", phone) : null;
  if (!existing) {
    for (const column of CHANNEL_ID_COLUMNS) { /* wa_id, shopify_customer_id, … */ }
  }
  if (existing) return mergeInto(supabase, existing, incoming); // fill-missing only, never overwrite

  if (phone) {
    // atomic INSERT ... ON CONFLICT (phone) — cannot 23505-race, unlike a
    // plain lookup-then-insert. This RPC is the direct fix for load-test
    // findings F1/F2 (docs/LoadTestReport.md).
    const { data: rpcId } = await supabase.rpc("upsert_customer_by_phone", { p_incoming: incoming });
    if (rpcId) return rpcId as string;
  }
  // channel-id-only fallback: insert, and on 23505 re-read + merge into the winner
}
```

**Use case — called identically from every channel:**

```ts
// apps/worker/src/handlers/shopify/orders.ts, apps/web .../manychat/lead, .../manychat/order,
// apps/worker/src/handlers/whatsapp/index.ts — same call shape everywhere:
customerId = await upsertCustomerByIdentity(supabase, {
  phone: shopifyOrder.customer?.phone,
  full_name: shopifyOrder.customer?.first_name + " " + shopifyOrder.customer?.last_name,
  source: "shopify",
});
```

**Result-based verification:** `load-tests/sql/identity_race_2k.sql` fires
30 concurrent clients at 50 "hot" phone numbers through
`upsert_customer_by_phone` for 20 seconds. Expected/measured result
(`docs/LoadTestReport-2k.md` §2): **148,960 transactions, 0 failed, and a
post-run count of duplicate customer rows per hot phone = 0.** If a future
change to this path reintroduces a race, that duplicate-row count is the
number that will go non-zero — that's the assertion to run, not just "no
errors thrown."

### 5.2 Optimistic-lock claim before an irreversible external call

**Problem:** booking a courier shipment (or any call to a non-idempotent
external API) is **not cancellable** — if two concurrent requests (a
double-click, a retry) both pass a status check and both call the courier,
you get two real shipments, two real CN numbers, and a customer billed
twice. Checking-then-acting is not enough; the check and the claim must be
the same atomic operation.

**Pattern:** `UPDATE ... WHERE id = X AND status = <expected> RETURNING *`.
Only the request that actually flips the row proceeds — every other
concurrent request gets zero rows back and a clean 409, *before* it ever
touches the external API.

```ts
// apps/web/src/app/api/orders/[id]/book-courier/route.ts
if (!canTransitionOrderStatus(order.status, "booked")) {
  return apiError(409, "INVALID_TRANSITION", `Order in status '${order.status}' cannot be booked.`);
}

// Claim atomically BEFORE calling the courier — the WHERE clause is the lock.
const { data: claimedOrder } = await supabase
  .from("orders")
  .update({ status: "booked" })
  .eq("id", order.id)
  .eq("status", order.status)   // <-- the optimistic-lock condition
  .select("*")
  .maybeSingle();
if (!claimedOrder) {
  return apiError(409, "INVALID_TRANSITION", "Order was already booked by another request.");
}

try {
  booking = await bookCourierShipment(supabase, courier, { /* … */ });
} catch (err) {
  // The courier call never went through — release the claim so a retry can succeed.
  await supabase.from("orders").update({ status: order.status }).eq("id", order.id).eq("status", "booked");
  /* … */
}
// If the shipments insert fails AFTER a successful courier call, the order
// status is deliberately NOT reverted — a real CN already exists at the
// courier; reverting would let a retry create a second, duplicate shipment.
```

**Use case elsewhere:** the same `.eq("status", expected)` shape guards
`/api/orders/:id/confirm|cancel`, `/api/orders/bulk/status`, and
`/api/orders/bulk/book` — anywhere a status transition gates a real side
effect.

**Result-based verification:** `load-tests/sql/courier_claim_race_2k.sql`
races 30 concurrent clients against 50 hot `packed` orders for 20s.
Measured: **359,255 transactions, 0 failed, exactly 1 successful claim per
order — every time**, confirmed by `SELECT order_id, count(*) FROM
race_claims GROUP BY order_id HAVING count(*) <> 1` returning 0 rows.

### 5.3 Idempotency via a DB unique constraint (not application logic)

**Problem:** webhook senders (ManyChat, Shopify, WhatsApp) retry on any
non-2xx response or timeout, often with **no delivery id** to dedupe on at
the HTTP layer. Trying to prevent duplicates in application code (a
lookup-then-insert) is itself a race under concurrent retries.

**Pattern:** put a `UNIQUE` constraint on a deterministic dedupe key and
let Postgres be the single source of truth via `ON CONFLICT DO NOTHING`
(or catch `23505` and re-read).

```sql
-- supabase/migrations/20250101000200_integrations_webhook_events.sql
create table webhook_events (
  …
  unique (provider, external_id)   -- idempotency guard (spec 9.3) — duplicate
                                    -- deliveries become no-ops, not errors
);
```

```sql
-- supabase/migrations/20250101003200_orders_source_dedupe_key.sql (this
-- session's ManyChat-order fix)
alter table orders add column source_dedupe_key text unique;
```

```ts
// apps/web/src/app/api/inbound/manychat/order/route.ts
const dedupeKey = buildDedupeKey({ subscriberId, checkoutId });
const { error } = await supabase
  .from("orders")
  .insert({ …, source_dedupe_key: dedupeKey })
  /* on 23505, re-select by source_dedupe_key and return that existing order
     instead of erroring — the retry is a no-op, not a failure */
```

**Result-based verification:**
`load-tests/sql/manychat_dedupe_race_2k.sql` fires 30 clients at 20 hot
dedupe keys for 20s. Measured: **336,686 transactions, 0 failed, and
`SELECT source_dedupe_key, count(*) FROM orders GROUP BY
source_dedupe_key HAVING count(*) <> 1` returns 0 rows** — exactly one
order per hot key regardless of how many "retries" raced for it.

### 5.4 The order status state machine

**Problem:** an order's status has real-world side effects at every
transition (inventory commit/release, courier booking, timeline events) —
an illegal transition (e.g. `delivered` → `new`) must be structurally
impossible, not just discouraged by UI.

**Pattern:** an explicit adjacency map + a pure guard function, imported
by both server routes and the client-side Kanban drag guard.

```ts
// packages/shared/src/orders.ts
export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  new: ["confirming", "confirmed", "cancelled"],
  confirming: ["confirmed", "cancelled"],
  confirmed: ["packed", "cancelled"],
  packed: ["booked", "cancelled"],
  booked: ["in_transit", "cancelled"],
  in_transit: ["out_for_delivery", "failed_attempt", "returning"],
  out_for_delivery: ["delivered", "failed_attempt", "returning"],
  failed_attempt: ["out_for_delivery", "returning", "cancelled"],
  returning: ["returned"],
  returned: ["refunded"],
  delivered: ["refunded"],
  cancelled: [],
  refunded: [],
};
export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return ORDER_STATUS_TRANSITIONS[from]?.includes(to) ?? false;
}
```

**Use case:** every status-changing API route calls this *before* doing
anything (`book-courier`, `confirm`, `cancel`, `bulk/status`, and the
`/api/shipments/:id/track` / `/api/shipments/sync` reconciler, which maps
a courier's raw shipment status onto an order status and only applies it
if `canTransitionOrderStatus` allows it — so a stale/out-of-order courier
webhook can never regress an order).

**Result:** run `npm run typecheck` after editing this map — every call
site is typed against the `OrderStatus` union, so a typo'd status string
is a compile error, not a runtime surprise.

### 5.5 Credential vault (AES-256-GCM)

**Problem:** every integration (Shopify, Meta, WhatsApp, 4 couriers)
needs a secret stored at rest, readable only by server code, never by the
client, and never logged in plaintext.

**Pattern:** encrypt the credentials JSON blob before it touches the
database; envelope format is versioned so key rotation is possible later.

```ts
// packages/shared/src/crypto.ts — envelope: [1 byte version][12-byte IV][16-byte GCM tag][ciphertext]
export function encryptCredentials(plaintext: object, key: Buffer): Buffer { /* AES-256-GCM */ }
export function decryptCredentials(envelope: Buffer, key: Buffer): object { /* … */ }
export function getEncryptionKeyFromEnv(): Buffer { /* reads CREDENTIALS_ENC_KEY, 32-byte hex */ }
```

**Use case:**

```ts
// packages/couriers/src/postex.ts
export async function getConnectedPostExClient(supabase: SupabaseClient): Promise<PostExClient | null> {
  const { data } = await supabase.from("integrations")
    .select("status, credentials_encrypted").eq("provider", "postex")
    .order("updated_at", { ascending: false }).limit(1).maybeSingle();
  if (!data || data.status !== "connected") return null;
  const envelope = byteaToBuffer(data.credentials_encrypted);
  const credentials = decryptCredentials(envelope, getEncryptionKeyFromEnv()) as PostExCredentials;
  return new PostExClient(credentials.token, credentials.pickup_address_code);
}
```

**Rule of thumb:** any list/read endpoint for `integrations` must
explicitly select a column list that **excludes** `credentials_encrypted`
— decrypt only inside a server/worker runtime, never send even the
ciphertext to the browser.

### 5.6 Courier adapter abstraction (strategy pattern) + status normalization

**Problem:** 4 couriers (Leopards, PostEx, TCS, Trax), each with a
different booking payload shape, auth scheme, and — critically — a
completely different vocabulary of status strings (PostEx alone has
**three separate status vocabularies**: a numeric code table, free-text
messages, and a separate overall-order-status enum). The rest of the app
must see one normalized shape.

**Pattern:** one dispatcher function over per-courier clients, each
returning the same `{ cnNumber, labelUrl }` shape; a `normalize*Status()`
function per courier mapping onto one shared `ShipmentStatus` enum.

```ts
// packages/couriers/src/booking.ts
export async function bookCourierShipment(
  supabase: SupabaseClient, courier: BookableCourier, input: CourierBookingRequest,
): Promise<CourierBookingResult> {
  if (courier === "postex") {
    const postex = await getConnectedPostExClient(supabase);
    if (!postex) throw new CourierUnavailableError(`${COURIER_DISPLAY_NAMES.postex} is not connected. …`);
    return postex.bookShipment({ consigneeName: input.consigneeName, cityName: input.shippingCity, /* … */ });
  }
  if (courier === "tcs") { /* same shape, TCSClient */ }
  if (courier === "trax") { /* same shape, TraxClient */ }
  // leopards: needs a numeric destination_city_id resolved via findCityId first
}
```

```ts
// packages/shared/src/shipments.ts — one enum every adapter maps onto
export const SHIPMENT_STATUSES = ["booked","picked","in_transit","out_for_delivery",
  "delivered","failed_attempt","return_initiated","returned","lost","cancelled"] as const;

// PostEx: prefer the stable numeric code, fall back to free-text matching —
// the free-text message TEMPLATES for some codes (e.g. "Attempt Made: <reason>"),
// so the code is the reliable match key.
export function normalizePostExStatus(rawStatus: string, messageCode?: string): ShipmentStatus {
  if (messageCode) {
    const byCode = POSTEX_STATUS_CODE_MAP[messageCode.trim()];
    if (byCode) return byCode;
  }
  return POSTEX_STATUS_MAP[rawStatus.trim().toLowerCase()] ?? "in_transit";
}
```

**Adding a 5th courier:** implement a client with `bookShipment()` +
`track()`/`listOrders()`, a `normalize<Courier>Status()` function in
`packages/shared/src/shipments.ts`, add the courier to `COURIERS` in the
same file (mirrors the DB `check` constraint on `shipments.courier` —
update the migration too), a branch in `bookCourierShipment()`, and a
`getConnected<Courier>Client()` following the exact shape in §5.5. The
"Book courier" picker UI and `/api/shipments/sync` bulk-refresh loop both
pick up new couriers automatically once they're in the dispatcher.

**Result-based verification:** the bounded-pool `module_courier.sql` /
`module_courier_sync.sql` load-test scripts exercise the claim→book and
bulk-sync-update code paths directly against the DB layer (§9 below) —
`docs/LoadTestReport-2k.md` §3 has the measured numbers. The couriers'
actual HTTP behavior (this session's Leopards/PostEx field-name and
status-vocabulary fixes) was verified against live production error text
and a real merchant-portal screenshot, not simulated — load tests
intentionally don't fake external HTTP calls (see §9's scope disclosure).

### 5.7 Queue + backoff retry pattern

**Problem:** webhook processing must survive a worker crash mid-job, a
downstream 5xx, or a transient network blip — without ever double-applying
a webhook's side effects if it's retried.

**Pattern:** the receiver's only job is to store the raw payload
idempotently and enqueue; the worker's handler is itself idempotent
(re-checks `webhook_events.status`), and BullMQ retries on a fixed
schedule before giving up into a visible dead-letter state.

```ts
// packages/shared/src/jobs.ts
export const WEBHOOK_INGEST_RETRY_DELAYS_MS = [60_000, 300_000, 1_800_000, 7_200_000] as const; // 1m→5m→30m→2h
export const WEBHOOK_INGEST_MAX_ATTEMPTS = WEBHOOK_INGEST_RETRY_DELAYS_MS.length + 1;
```

```
apps/worker/src/handlers/index.ts:
  load webhook_events row by id
  → if already 'processed', return (no-op — safe to run twice)
  → mark 'processing'
  → dispatch by (provider, topic) to the specific handler
  → mark 'processed' on success, or 'failed' + rethrow so BullMQ retries
```

**Where to see the result:** Settings → System Health (owner-only) shows
every `webhook_events` row with `status = 'failed'` after the final
retry — that list *is* the dead-letter queue, surfaced in the UI rather
than only visible in Redis/BullMQ's internal state.

### 5.8 Theming system (this session's addition)

**Problem:** 5 themes (Light, Midnight, Charcoal, Sunset, Sunset Dark)
need to share one accent-gradient system app-wide without every component
hardcoding colors, and must apply before first paint (no flash of the
wrong theme).

**Pattern:** two independent CSS axes — a `.dark` class (light/dark) and
a `data-theme-variant` attribute (accent family) — combined at the
`:root`/`.dark` selector level, with a single shared set of gradient
tokens every component reads instead of a fixed color.

```css
/* apps/web/src/app/globals.css */
:root { --accent-grad-start: #...; --accent-grad-end: #...; --accent-glow: #...; }
.dark[data-theme-variant="charcoal"] { --accent-grad-start: #...; /* … */ }
:root[data-theme-variant="sunset"]:not(.dark) { --accent-grad-start: #...; /* … */ }

.btn-gradient { background: linear-gradient(135deg, var(--accent-grad-start), var(--accent-grad-end)); }
.nav-link-active { box-shadow: 0 0 0 1px var(--accent-glow); }
```

```ts
// apps/web/src/lib/theme.ts — the ONE place that knows the theme→DOM mapping
export type ThemeName = "light" | "dark" | "dark-charcoal" | "sunset" | "sunset-dark";
export function applyTheme(theme: ThemeName): void {
  const root = document.documentElement;
  root.classList.toggle("dark", isDarkTheme(theme));
  root.setAttribute("data-theme-variant",
    theme === "dark-charcoal" ? "charcoal" : theme === "sunset" || theme === "sunset-dark" ? "sunset" : "");
  window.localStorage.setItem("theme", theme);
}
```

An inline `<script>` in `apps/web/src/app/layout.tsx` runs this same
logic **before** React hydrates, reading `localStorage` synchronously —
that's what prevents a flash of the wrong theme on load.

**Adding a 6th theme:** add the name to `ThemeName`/`THEME_NAMES` in
`theme.ts`, a CSS block keyed off the same `.dark`/`data-theme-variant`
combination, and a swatch entry in
`apps/web/src/app/(app)/settings/branding/theme-picker.tsx`. Nothing else
needs to change — every component already reads the shared
`--accent-grad-*` tokens instead of a hardcoded color.

**Result check:** `npm run build` (not just `npm run typecheck`) —
CSS errors (like a stray `*/` inside a token name that prematurely closes
a comment) only surface at build time, not typecheck. This bit this
session once; always verify theme CSS changes with a real build.

---

## 6. Module map (routes → key files → data)

| Module | Route(s) | Key server files | Core RPC/table |
|---|---|---|---|
| Dashboard | `/` | `app/(app)/page.tsx`, `dashboard-charts.tsx` | reads `orders`/`shipments`/`ad_insights_daily` |
| Orders | `/orders`, `/orders/:id`, `/orders/new` | `api/orders/route.ts`, `api/orders/[id]/*`, `api/orders/bulk/*` | `orders`, `order_items`, `order_timeline`; `generate_order_number()` |
| Customers (CRM) | `/customers`, `/customers/:id` | `api/customers/route.ts` | `customers`; `upsert_customer_by_phone()` |
| Inventory | `/inventory`, `/inventory/:variantId` | `api/inventory/adjust/route.ts` | `inventory_levels`, `inventory_movements`; `adjust_inventory_level()` |
| Inbox | `/inbox` | `api/conversations/*` | `conversations`, `messages`; `upsert_inbound_conversation()` |
| Ads | `/ads` | `lib/meta/client.ts`, `api/integrations/meta_ads/*` | `campaigns`, `ad_insights_daily` |
| Courier | `/courier`, `api/orders/:id/book-courier`, `api/shipments/*` | `packages/couriers/src/{leopards,postex,tcs,trax,booking}.ts` | `shipments` |
| Automations | `/automations` | `api/automations/*`, worker `handlers/automations/*` | `automation_rules`, `automation_runs` |
| Integrations | `/settings/integrations` | `api/integrations/*` | `integrations` (encrypted vault) |
| Team/RBAC | `/settings/team` | `api/team/*` | `profiles` |

Full route/endpoint inventory (much more detail per module) lives in
`README.md` — this table is the map to start from, not a replacement.

## 7. Database schema

33 migrations in `supabase/migrations/`, applied in filename order.
Conventions worth internalizing before writing a new one:

- Every table: `id uuid` PK (`gen_random_uuid()`), `created_at`/`updated_at timestamptz` (append-only logs skip `updated_at`).
- Money columns: `numeric(12,2)` (PKR).
- **RLS is enabled on every single table** — a new table without a matching RLS-policy migration is a bug, not an oversight to fix later.
- Reads are open to any active profile; writes go through `has_role(...)`.
- See `docs/ERD.md` for the full entity-relationship diagram.

```bash
supabase start     # local stack — applies every migration + supabase/seed.sql
supabase db reset  # re-apply from scratch
supabase db push   # apply to a linked remote project
```

## 8. Adding new things — checklists

**New RBAC capability:** `packages/shared/src/rbac.ts` (`CAPABILITIES` +
`CAPABILITY_MATRIX`) → `requireRole("...")` in the route → matching RLS
policy migration. All three or it's a gap.

**New courier:** see §5.6 above.

**New integration provider (key/token auth, not OAuth):** add one row to
`PROVIDER_CONFIG` in `packages/shared/src/integrations.ts` (display name,
`authType`, form `fields`) — the Connect dialog, zod validation, and
encryption all derive from that map. Extend the `provider` CHECK
constraint in a new migration.

**New automation action:** add a case to `runAutomationAction` in
`apps/worker/src/handlers/automations/actions.ts`; if it's async/delayed
like `wait`, follow that action's pattern of enqueuing a resume job
`{ trigger, entityId, ruleId, actionIndex }` rather than blocking the
worker.

**New Shopify webhook topic:** add a row to the topic→handler map in
`apps/worker/src/handlers/shopify/index.ts`; reuse the existing
`upsertOrderFromShopify`/`upsertCustomerByIdentity` helpers rather than
writing new upsert logic — that's what keeps every entry channel
converging on the same identity-resolution and idempotency guarantees.

---

## 9. Results-based verification instructions

Don't take a change on faith — here's exactly how to check each layer,
and what a passing result actually looks like.

### 9.1 Static checks (run before every commit)

```bash
npm run typecheck   # tsc --noEmit across all 3 workspaces — must be 0 errors
npm run build        # full Next.js + worker build — CATCHES CSS ERRORS TYPECHECK MISSES
npm run lint          # eslint over apps/web/src, apps/worker/src, packages/shared/src
npm test               # @fabble/shared unit tests (crypto.ts, phone.ts, etc.)
```

**Expected result:** all four exit 0 with no errors. `npm run build`
specifically is not optional/redundant with typecheck — CSS/asset errors
(malformed comments, missing imports) only surface there.

### 9.2 Manual QA per module

For any UI change: `npm run dev:web`, sign up (first account becomes
`owner`), and actually click through the affected flow — status
transitions, the RBAC-gated buttons (create a second `viewer` account to
confirm hidden/disabled controls), and both light and dark/every theme
variant if the change touches `globals.css`.

### 9.3 Concurrency / load verification

The `load-tests/` suite exercises the **database/domain transaction
layer** — the exact SQL each route or RPC executes — under real
concurrent contention, using `pgbench` against a local ephemeral Postgres
instance with every migration applied. It does **not** exercise live
HTTP, real courier/WhatsApp APIs, or the Next.js render layer — that
scope is stated explicitly in every load-test report so results aren't
overclaimed.

```bash
# one-time setup
createdb fabble_load
for f in supabase/migrations/*.sql; do psql -d fabble_load -f "$f"; done
psql -d fabble_load -f load-tests/sql/seed_2k.sql

# targeted concurrency races (~20s each)
pgbench -d fabble_load -f load-tests/sql/identity_race_2k.sql        -c 30 -j 4 -T 20 -n
pgbench -d fabble_load -f load-tests/sql/courier_claim_race_2k.sql   -c 30 -j 4 -T 20 -n
pgbench -d fabble_load -f load-tests/sql/manychat_dedupe_race_2k.sql -c 30 -j 4 -T 20 -n

# 4-module concurrent omnichannel test (true cross-module contention)
pgbench -d fabble_load -f load-tests/sql/module_orders.sql       -c 18 -j 4 -T 60 -n -r &
pgbench -d fabble_load -f load-tests/sql/module_courier.sql      -c 18 -j 4 -T 60 -n -r &
pgbench -d fabble_load -f load-tests/sql/module_chats.sql        -c 18 -j 4 -T 60 -n -r &
pgbench -d fabble_load -f load-tests/sql/module_courier_sync.sql -c 18 -j 4 -T 60 -n -r &
wait
```

**Expected results** (last measured in `docs/LoadTestReport-2k.md`,
2026-07-20, commit `6e95fa1`):

| Check | Expected | Last measured |
|---|---|---|
| Identity race — duplicate customers per hot phone | 0 | 0 (148,960 txns) |
| Courier claim race — claims per hot order | exactly 1 | 1 (359,255 txns) |
| ManyChat dedupe — orders per hot dedupe key | exactly 1 | 1 (336,686 txns) |
| Inventory oversell — `available` after exhausting stock | 0, never negative | 0 |
| 4-module concurrent run — failed transactions | 0 | 0 (84,377 txns total) |
| Cross-module integrity matrix (orphans, dup order numbers, negative inventory, etc.) | all 0 | all 0 |

If any of these numbers go non-zero after a change, that's a real
regression in one of the patterns in §5 — treat it the same way this
session treated the two real regressions it found (the seed-script
sequence collision, documented transparently in
`docs/LoadTestReport-2k.md` §3, and the historical F1–F6 findings in
`docs/LoadTestReport.md` that the patterns in §5.1–5.3 exist to fix).

### 9.4 Reading the load-test report history

`docs/LoadTestReport.md` → `LoadTestReport-3k.md` → `LoadTestReport-3k-v2.md`
→ `OmnichannelLoadTest-4k.md` → `LoadTestReport-2k.md` is a chronological
record of *found-and-fixed* concurrency bugs, each with a before/after
comparison. Reading that sequence is the fastest way to understand *why*
the patterns in §5 look the way they do — every one of them was written
in direct response to a measured failure, not speculative hardening.
