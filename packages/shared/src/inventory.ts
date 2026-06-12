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
  "correction",
  "damage",
] as const;

export type InventoryMovementReason = (typeof INVENTORY_MOVEMENT_REASONS)[number];

export const INVENTORY_MOVEMENT_REASON_LABELS: Record<InventoryMovementReason, string> = {
  sale: "Sale",
  return: "Return",
  restock: "Restock",
  correction: "Correction",
  damage: "Damage",
};

export const INVENTORY_REFERENCE_TYPES = ["order", "shipment", "manual"] as const;
export type InventoryReferenceType = (typeof INVENTORY_REFERENCE_TYPES)[number];
