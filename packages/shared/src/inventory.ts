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
