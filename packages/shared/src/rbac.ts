/**
 * RBAC capability matrix (spec section 7).
 *
 * Enforcement happens at three layers; this module is the single source of
 * truth for layers 2 and 3:
 *   1. Supabase RLS policies (supabase/migrations/..._rls_policies.sql)
 *   2. API route middleware (`requireRole` in apps/web)
 *   3. UI hiding/disabling of controls
 */

export const ROLES = ["owner", "manager", "agent", "viewer"] as const;

export type Role = (typeof ROLES)[number];

export const CAPABILITIES = [
  /** View dashboard/orders (and other read-only module views). */
  "view",
  /** Confirm/edit orders, book courier. */
  "orders.write",
  /** Delete (soft-delete) orders. */
  "orders.delete",
  /** Create/edit customer records (notes, tags, risk override). */
  "customers.write",
  /** Send messages from the unified inbox. */
  "inbox.send",
  /** Adjust inventory levels. */
  "inventory.adjust",
  /** Create/edit products and variants in the catalog. */
  "products.write",
  /** Delete (soft-delete) products and variants. */
  "products.delete",
  /** Meta Ads write (pause campaigns, change budget). */
  "ads.write",
  /** Create/edit automations. */
  "automations.edit",
  /** Connect/disconnect integrations. */
  "integrations.manage",
  /** COD settlement marking. */
  "cod.settle",
  /** Team management (roles, activation, invites). */
  "team.manage",
  /** Bulk data export (.xlsx) of orders/customers/inventory. Deliberately
   *  narrower than `view`: an export is a bulk, offline, unaudited copy of
   *  data that includes customer PII (name, phone, address) -- gating it on
   *  the same capability as viewing a single record on-screen let the
   *  lowest-trust role (`viewer`) bulk-download the entire customer list. */
  "data.export",
  /** Create/edit/delete expense entries and view P&L. */
  "accounting.edit",
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/** Roles allowed per capability — mirrors the table in spec section 7. */
const CAPABILITY_MATRIX: Record<Capability, readonly Role[]> = {
  view: ["owner", "manager", "agent", "viewer"],
  "orders.write": ["owner", "manager", "agent"],
  "orders.delete": ["owner"],
  "customers.write": ["owner", "manager", "agent"],
  "inbox.send": ["owner", "manager", "agent"],
  "inventory.adjust": ["owner", "manager"],
  "products.write": ["owner", "manager"],
  "products.delete": ["owner"],
  "ads.write": ["owner", "manager"],
  "automations.edit": ["owner", "manager"],
  "integrations.manage": ["owner"],
  "cod.settle": ["owner", "manager"],
  "team.manage": ["owner"],
  "data.export": ["owner", "manager"],
  "accounting.edit": ["owner", "manager"],
};

/** True when `role` is allowed to perform `capability`. */
export function can(role: Role, capability: Capability): boolean {
  return CAPABILITY_MATRIX[capability].includes(role);
}

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}
