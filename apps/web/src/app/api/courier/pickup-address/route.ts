import { NextResponse } from "next/server";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/courier/pickup-address — registers a new pickup/return warehouse
 * address with PostEx (`create-merchant-address`). PostEx-only: Leopards'
 * shipper/return address is account-level configuration managed on their
 * own merchant portal, with no equivalent "register a location" API.
 *
 * Body: `{ address, address_type_id: 1 | 2, city_name, contact_person_name, phone1, phone2, phone3?, warehouse_manager_name? }`
 * (`address_type_id`: 1 = Return, 2 = Pickup).
 */
export async function POST(request: Request) {
  const check = await requireRole("integrations.manage");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const address = typeof body?.address === "string" ? body.address.trim() : "";
  const addressTypeId = body?.address_type_id === 1 || body?.address_type_id === 2 ? body.address_type_id : null;
  const cityName = typeof body?.city_name === "string" ? body.city_name.trim() : "";
  const contactPersonName = typeof body?.contact_person_name === "string" ? body.contact_person_name.trim() : "";
  const phone1 = typeof body?.phone1 === "string" ? body.phone1.trim() : "";
  const phone2 = typeof body?.phone2 === "string" ? body.phone2.trim() : "";
  const phone3 = typeof body?.phone3 === "string" ? body.phone3.trim() : undefined;
  const wareHouseManagerName =
    typeof body?.warehouse_manager_name === "string" ? body.warehouse_manager_name.trim() : undefined;

  if (!address || !addressTypeId || !cityName || !contactPersonName || !phone1 || !phone2) {
    return apiError(
      400,
      "INVALID_BODY",
      "'address', 'address_type_id' (1 or 2), 'city_name', 'contact_person_name', 'phone1' and 'phone2' are required.",
    );
  }

  const supabase = createClient();
  const postex = await getConnectedPostExClient(supabase);
  if (!postex) {
    return apiError(503, "COURIER_UNAVAILABLE", "PostEx is not connected. Connect it in Settings → Integrations.");
  }

  try {
    await postex.createPickupAddress({
      address,
      addressTypeId,
      cityName,
      contactPersonName,
      phone1,
      phone2,
      phone3,
      wareHouseManagerName,
    });
  } catch (err) {
    return apiError(502, "COURIER_ERROR", err instanceof Error ? err.message : "Failed to create PostEx pickup address.");
  }

  return NextResponse.json({ created: true });
}
