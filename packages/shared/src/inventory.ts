/**
 * Inventory adjustment constants (spec 4.4 / 6.4).
 *
 * `inventory_movements.reason` and `.reference_type` have no DB check
 * constraint (per the comment in
 * `supabase/migrations/20250101000400_catalog_inventory.sql`) — these are
 * the conventional values used by the UI and worker.
 */

export const INVENTORY_MOVEMENT_REASONS = [
  "sale",
  "return",
  "restock",
  "purchase",
  "correction",
  "damage",
] as const;

export type InventoryMovementReason = (typeof INVENTORY_MOVEMENT_REASONS)[number];

export const INVENTORY_MOVEMENT_REASON_LABELS: Record<InventoryMovementReason, string> = {
  sale: "Sale",
  return: "Return",
  restock: "Restock",
  purchase: "Purchase (stock-in)",
  correction: "Correction",
  damage: "Damage",
};

/**
 * Reason that drives weighted-average cost. A movement with this reason and a
 * unit cost recomputes the variant's `avg_cost` (see the WAC trigger in
 * migration 20260731020000). Purchases are stock-in only (positive delta).
 */
export const WEIGHTED_AVERAGE_COST_REASON: InventoryMovementReason = "purchase";

/**
 * Live Inventory: 3-pool stock tracking (migration 20260802050000).
 *
 * Physical stock lives in exactly one of three pools per (variant, location)
 * at any time — Warehouse (`available`), Courier (`in_transit_qty`), or
 * Return (`return_qty`) — plus a fourth terminal state, Delivered, that is
 * not stored anywhere (units leave the system for good). Each action below
 * moves stock between exactly two pools; see `apply_inventory_pool_action()`.
 */
export const INVENTORY_POOL_ACTIONS = [
  "handover",
  "delivery",
  "return_initiate",
  "return_restock",
] as const;

export type InventoryPoolAction = (typeof INVENTORY_POOL_ACTIONS)[number];

export const INVENTORY_POOL_ACTION_LABELS: Record<InventoryPoolAction, string> = {
  handover: "Handover to courier",
  delivery: "Mark delivered",
  return_initiate: "Return initiated",
  return_restock: "Return restock",
};

export const INVENTORY_POOLS = ["warehouse", "courier", "return", "delivered"] as const;
export type InventoryPool = (typeof INVENTORY_POOLS)[number];

export const INVENTORY_POOL_LABELS: Record<InventoryPool, string> = {
  warehouse: "Warehouse",
  courier: "In-Transit",
  return: "Return",
  delivered: "Delivered",
};

/** Stock status thresholds for the Live Inventory grid (spec 3.1). */
export const LIVE_INVENTORY_LOW_STOCK_THRESHOLD = 10;

export type LiveInventoryStatus = "in_stock" | "low_stock" | "out_of_stock";

export function liveInventoryStatus(warehouseQty: number): LiveInventoryStatus {
  if (warehouseQty <= 0) return "out_of_stock";
  if (warehouseQty <= LIVE_INVENTORY_LOW_STOCK_THRESHOLD) return "low_stock";
  return "in_stock";
}

export const LIVE_INVENTORY_STATUS_LABELS: Record<LiveInventoryStatus, string> = {
  in_stock: "In Stock",
  low_stock: "Low Stock",
  out_of_stock: "Out of Stock",
};

/** One row of `inventory_pool_transactions` (spec 4.1's Transaction Log). */
export interface InventoryPoolTransaction {
  id: string;
  variant_id: string;
  location_id: string;
  action: InventoryPoolAction;
  from_pool: InventoryPool;
  to_pool: InventoryPool;
  quantity: number;
  prev_available: number;
  prev_in_transit: number;
  prev_return: number;
  new_available: number;
  new_in_transit: number;
  new_return: number;
  reference_type: string | null;
  reference_id: string | null;
  reference_label: string;
  notes: string | null;
  performed_by: string | null;
  performed_at: string;
}

/** One row of the Live Inventory grid (spec 3.1's main table). */
export interface LiveInventoryRow {
  variant_id: string;
  product_id: string;
  sku: string | null;
  product_title: string;
  variant_label: string;
  category: string | null;
  image_url: string | null;
  price: number;
  warehouse_qty: number;
  in_transit_qty: number;
  return_qty: number;
  available_qty: number;
  status: LiveInventoryStatus;
}

export interface LiveInventorySummary {
  total_products: number;
  warehouse_qty: number;
  in_transit_qty: number;
  return_qty: number;
  available_qty: number;
}
