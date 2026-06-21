import { NextResponse } from "next/server";
import { COURIERS, SHIPMENT_STATUSES, type Courier, type ShipmentStatus } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: { id: string };
}

/** GET /api/shipments/:id — full shipment detail for the Courier "View" page. */
export async function GET(_request: Request, { params }: RouteContext) {
  const check = await requireRole("view");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: shipment, error } = await supabase
    .from("shipments")
    .select(
      "id, order_id, courier, cn_number, label_url, cod_amount, weight_grams, pieces, status, status_raw, delivered_at, returned_at, cod_settled, cod_settled_at, tracking_history, last_polled_at, created_at, customer_address, customer_phone, customer_city, shipper_name, shipper_phone, shipper_address, shipper_city, orders(order_number, shipping_name, shipping_phone, shipping_address, shipping_city)",
    )
    .eq("id", params.id)
    .maybeSingle();
  if (error) return apiError(500, "DB_ERROR", error.message);
  if (!shipment) return apiError(404, "NOT_FOUND", "Shipment not found.");

  return NextResponse.json({ shipment });
}

/**
 * PATCH /api/shipments/:id — manual correction of shipment fields (courier,
 * CN number, COD amount, status, weight/pieces). For when staff need to fix
 * a mis-entered booking outside of the courier-tracking sync flow.
 */
export async function PATCH(request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return apiError(400, "INVALID_BODY", "Request body must be JSON.");

  const supabase = createClient();
  const { data: existing, error: loadError } = await supabase
    .from("shipments")
    .select("id, order_id, courier, cn_number")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!existing) return apiError(404, "NOT_FOUND", "Shipment not found.");

  const update: Record<string, unknown> = {};

  if ("courier" in body) {
    if (!COURIERS.includes(body.courier as Courier)) return apiError(400, "INVALID_BODY", "Invalid courier.");
    update.courier = body.courier;
  }
  if ("cn_number" in body) {
    update.cn_number = typeof body.cn_number === "string" && body.cn_number.trim() ? body.cn_number.trim() : null;
  }
  if ("status" in body) {
    if (body.status !== null && !SHIPMENT_STATUSES.includes(body.status as ShipmentStatus)) {
      return apiError(400, "INVALID_BODY", "Invalid status.");
    }
    update.status = body.status;
  }
  if ("cod_amount" in body) {
    if (body.cod_amount !== null && (typeof body.cod_amount !== "number" || !Number.isFinite(body.cod_amount) || body.cod_amount < 0)) {
      return apiError(400, "INVALID_BODY", "'cod_amount' must be a non-negative number or null.");
    }
    update.cod_amount = body.cod_amount;
  }
  if ("weight_grams" in body) {
    if (body.weight_grams !== null && (typeof body.weight_grams !== "number" || !Number.isFinite(body.weight_grams) || body.weight_grams <= 0)) {
      return apiError(400, "INVALID_BODY", "'weight_grams' must be a positive number or null.");
    }
    update.weight_grams = body.weight_grams;
  }
  if ("pieces" in body) {
    if (typeof body.pieces !== "number" || !Number.isInteger(body.pieces) || body.pieces < 1) {
      return apiError(400, "INVALID_BODY", "'pieces' must be a positive whole number.");
    }
    update.pieces = body.pieces;
  }
  for (const field of [
    "customer_address",
    "customer_phone",
    "customer_city",
    "shipper_name",
    "shipper_phone",
    "shipper_address",
    "shipper_city",
  ] as const) {
    if (field in body) {
      if (body[field] !== null && typeof body[field] !== "string") {
        return apiError(400, "INVALID_BODY", `'${field}' must be a string or null.`);
      }
      update[field] = typeof body[field] === "string" && body[field].trim() ? (body[field] as string).trim() : null;
    }
  }

  if (Object.keys(update).length === 0) return apiError(400, "INVALID_BODY", "No updatable fields supplied.");

  const { data: shipment, error: updateError } = await supabase
    .from("shipments")
    .update(update)
    .eq("id", params.id)
    .select("*")
    .single();
  if (updateError) return apiError(500, "DB_ERROR", updateError.message);

  await supabase.from("order_timeline").insert({
    order_id: existing.order_id,
    event: "shipment_updated",
    detail: { fields: Object.keys(update) },
    actor: `user:${check.auth.user.id}`,
  });

  return NextResponse.json({ shipment });
}

/**
 * DELETE /api/shipments/:id — permanently removes a shipment record (e.g. a
 * mistaken manual entry). RLS restricts this to owners
 * (`shipments_delete_owner`); `requireRole` mirrors that at the API layer.
 */
export async function DELETE(_request: Request, { params }: RouteContext) {
  const check = await requireRole("orders.delete");
  if (!check.ok) return check.response;

  const supabase = createClient();
  const { data: existing, error: loadError } = await supabase
    .from("shipments")
    .select("id, order_id, courier, cn_number")
    .eq("id", params.id)
    .maybeSingle();
  if (loadError) return apiError(500, "DB_ERROR", loadError.message);
  if (!existing) return apiError(404, "NOT_FOUND", "Shipment not found.");

  const { error: deleteError } = await supabase.from("shipments").delete().eq("id", params.id);
  if (deleteError) return apiError(500, "DB_ERROR", deleteError.message);

  await supabase.from("order_timeline").insert({
    order_id: existing.order_id,
    event: "shipment_deleted",
    detail: { courier: existing.courier, cn_number: existing.cn_number },
    actor: `user:${check.auth.user.id}`,
  });

  return NextResponse.json({ deleted: true });
}
