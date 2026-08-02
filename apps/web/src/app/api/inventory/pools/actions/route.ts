import { NextResponse } from "next/server";
import { z } from "zod";
import { INVENTORY_POOL_ACTIONS } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface InventoryLevelRow {
  id: string;
  variant_id: string;
  location_id: string;
  available: number;
  committed: number;
  in_transit_qty: number;
  return_qty: number;
}

const bodySchema = z.object({
  variant_id: z.string().uuid(),
  location_id: z.string().uuid().nullable().optional(),
  action: z.enum(INVENTORY_POOL_ACTIONS),
  quantity: z.number().int().positive().max(1_000_000),
  reference_label: z.string().trim().min(1).max(255),
  reference_id: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

/**
 * POST /api/inventory/pools/actions — Live Inventory quick actions (spec
 * section 3.3): Handover, Mark Delivered, Return Initiate, Return Restock.
 * Owner/manager only, mirroring `/api/inventory/adjust`. The RPC itself is
 * service-role-only (no PostgREST-exposed self-authorization), so this route
 * performs the role check before calling it with the admin client — same
 * pattern as the accounting module's sampling-cost RPC.
 */
export async function POST(request: Request) {
  const check = await requireRole("inventory.adjust");
  if (!check.ok) return check.response;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError(400, "INVALID_JSON", "Request body must be valid JSON.");
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "VALIDATION_ERROR", parsed.error.issues.map((i) => i.message).join(" "));
  }

  const supabase = createAdminClient();

  let locationId = parsed.data.location_id ?? null;
  if (!locationId) {
    const { data: defaultLocation } = await supabase
      .from("locations")
      .select("id")
      .eq("is_default", true)
      .maybeSingle<{ id: string }>();
    locationId = defaultLocation?.id ?? null;
  }
  if (!locationId) {
    return apiError(400, "NO_LOCATION", "No location is configured for this business.");
  }

  const { data, error } = await supabase
    .rpc("apply_inventory_pool_action", {
      p_variant_id: parsed.data.variant_id,
      p_location_id: locationId,
      p_action: parsed.data.action,
      p_quantity: parsed.data.quantity,
      p_reference_type: "manual",
      p_reference_id: parsed.data.reference_id ?? null,
      p_reference_label: parsed.data.reference_label,
      p_user_id: check.auth.profile.id,
      p_notes: parsed.data.notes ?? null,
    })
    .single<InventoryLevelRow>();

  if (error) {
    // The RPC raises a spec-worded message (e.g. "Insufficient warehouse
    // stock. You have 45 units in warehouse...") via errcode 23514 — surface
    // it verbatim rather than a generic DB error.
    const status = error.code === "23514" ? 400 : 500;
    return apiError(status, status === 400 ? "INSUFFICIENT_STOCK" : "DB_ERROR", error.message);
  }

  return NextResponse.json({ inventory_level: data });
}
