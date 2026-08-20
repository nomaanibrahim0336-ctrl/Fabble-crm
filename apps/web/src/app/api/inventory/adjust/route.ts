import { NextResponse } from "next/server";
import { INVENTORY_MOVEMENT_REASONS, log, type InventoryMovementReason } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedShopifyAdminClient } from "@/lib/shopify/admin-client";
import { createAdminClient, createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface InventoryLevelRow {
  id: string;
  variant_id: string;
  location_id: string;
  available: number;
  committed: number;
}

/**
 * POST /api/inventory/adjust — manual stock adjustment (spec 6.4).
 *
 * Body: `{ variant_id, location_id, delta, reason }`. Applies the
 * adjustment atomically via `adjust_inventory_level()` (records the
 * `inventory_movements` audit row), then best-effort pushes the same delta
 * to Shopify via `inventory_levels/adjust.json` if the variant/location are
 * mapped and Shopify is connected — the Hub is the source of truth for
 * manual adjustments (spec 6.4 conflict rule), so a push failure doesn't
 * fail the request.
 */
export async function POST(request: Request) {
  const check = await requireRole("inventory.adjust");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) {
    return apiError(400, "INVALID_BODY", "Request body must be JSON.");
  }

  const { variant_id, location_id, delta, reason, unit_cost } = body;
  if (typeof variant_id !== "string" || typeof location_id !== "string") {
    return apiError(400, "INVALID_BODY", "'variant_id' and 'location_id' are required.");
  }
  if (typeof delta !== "number" || !Number.isInteger(delta) || delta === 0) {
    return apiError(400, "INVALID_BODY", "'delta' must be a non-zero integer.");
  }
  if (typeof reason !== "string" || !INVENTORY_MOVEMENT_REASONS.includes(reason as InventoryMovementReason)) {
    return apiError(
      400,
      "INVALID_BODY",
      `'reason' must be one of: ${INVENTORY_MOVEMENT_REASONS.join(", ")}.`,
    );
  }

  // A 'purchase' is a stock-in that drives the weighted-average cost: it must
  // be a positive delta and carry a non-negative unit cost. Other reasons must
  // not carry a unit cost (only purchases move the average).
  let purchaseUnitCost: number | null = null;
  if (reason === "purchase") {
    if (delta <= 0) {
      return apiError(400, "INVALID_BODY", "A purchase must add stock ('delta' must be positive).");
    }
    if (typeof unit_cost !== "number" || !Number.isFinite(unit_cost) || unit_cost < 0) {
      return apiError(400, "INVALID_BODY", "A purchase requires a non-negative 'unit_cost'.");
    }
    purchaseUnitCost = unit_cost;
  } else if (unit_cost !== undefined && unit_cost !== null) {
    return apiError(400, "INVALID_BODY", "'unit_cost' is only accepted when reason is 'purchase'.");
  }

  const supabase = createClient();
  const { data: level, error } = await supabase
    .rpc("adjust_inventory_level", {
      p_variant_id: variant_id,
      p_location_id: location_id,
      p_delta: delta,
      p_reason: reason,
      p_reference_type: "manual",
      p_reference_id: null,
      p_unit_cost: purchaseUnitCost,
    })
    .single<InventoryLevelRow>();

  if (error) {
    if (error.code === "42501") {
      return apiError(403, "FORBIDDEN", "Only owners and managers can adjust inventory.");
    }
    // A caller-supplied variant_id/location_id that doesn't exist is a bad
    // REQUEST, not a server fault -- but adjust_inventory_level() inserts into
    // inventory_levels/inventory_movements, both of which carry FKs onto
    // variants(id)/locations(id), so Postgres raises 23503
    // (foreign_key_violation) and this used to fall through to a 500.
    // PGRST116 is the sibling case: PostgREST's `.single()` when the RPC
    // returns no row at all.
    if (error.code === "23503" || error.code === "PGRST116") {
      return apiError(
        404,
        "NOT_FOUND",
        "No such variant or location — check 'variant_id' and 'location_id'.",
      );
    }
    // adjust_inventory_level() rejects any decrement that would drive
    // available below zero (SQLSTATE 23514, "insufficient_stock: ...") — a
    // bad request, not a server fault. Without this branch it fell to the
    // 500 below, whose message production redacts, so the user saw a
    // generic internal error instead of why the adjustment was refused.
    // Same mapping the pools route already uses.
    if (error.code === "23514") {
      return apiError(400, "INSUFFICIENT_STOCK", error.message);
    }
    return apiError(500, "DB_ERROR", error.message);
  }

  // Best-effort two-way push to Shopify (spec 6.4). Hub stays the source of
  // truth even if this fails — log and continue.
  const admin = createAdminClient();
  const { data: variant } = await admin
    .from("variants")
    .select("shopify_inventory_item_id")
    .eq("id", variant_id)
    .maybeSingle<{ shopify_inventory_item_id: string | null }>();
  const { data: location } = await admin
    .from("locations")
    .select("shopify_location_id")
    .eq("id", location_id)
    .maybeSingle<{ shopify_location_id: string | null }>();

  if (variant?.shopify_inventory_item_id && location?.shopify_location_id) {
    try {
      const client = await getConnectedShopifyAdminClient(admin);
      if (client) {
        await client.rest("POST", "/inventory_levels/adjust.json", {
          location_id: location.shopify_location_id,
          inventory_item_id: variant.shopify_inventory_item_id,
          available_adjustment: delta,
        });
      }
    } catch (pushError) {
      log("error", "api.inventory.adjust", "Shopify inventory push failed", {
        error: pushError instanceof Error ? pushError.message : String(pushError),
      });
    }
  }

  return NextResponse.json({ inventory_level: level });
}
