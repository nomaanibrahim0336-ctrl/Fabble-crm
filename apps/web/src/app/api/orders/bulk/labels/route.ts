import { PDFDocument } from "pdf-lib";

import { apiError, requireRole } from "@/lib/api-auth";
import { getConnectedPostExClient } from "@/lib/couriers/postex";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const POSTEX_AIRWAY_BILL_CHUNK_SIZE = 10; // PostEx's get-invoice caps at 10 tracking numbers per call.

/**
 * POST /api/orders/bulk/labels — bulk-print courier labels (spec 6.2).
 *
 * Body: `{ order_ids: string[] }`. For each order's most recent shipment:
 * Leopards (and any courier with a stored `label_url`) is downloaded
 * directly; PostEx has no persistent label URL, so its shipments are
 * grouped into batches of up to 10 and fetched via the Airway Bill API
 * instead (`PostExClient.getAirwayBillPdf`). Every page is merged into one
 * PDF (via `pdf-lib`), returned as `application/pdf`. Orders with no
 * shipment/label, or whose label can't be fetched/parsed as a PDF, are
 * silently skipped.
 */
export async function POST(request: Request) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const orderIds = body?.order_ids;
  if (!Array.isArray(orderIds) || orderIds.length === 0 || !orderIds.every((id) => typeof id === "string")) {
    return apiError(400, "INVALID_BODY", "'order_ids' must be a non-empty array of strings.");
  }

  const supabase = createClient();
  const { data: shipments, error } = await supabase
    .from("shipments")
    .select("order_id, courier, cn_number, label_url, created_at")
    .in("order_id", orderIds as string[])
    .order("created_at", { ascending: false });
  if (error) return apiError(500, "DB_ERROR", error.message);

  const labelUrlByOrder = new Map<string, string>();
  const postexCnByOrder = new Map<string, string>();
  const seenOrders = new Set<string>();
  for (const shipment of shipments ?? []) {
    if (seenOrders.has(shipment.order_id)) continue; // keep only the most recent shipment per order
    if (shipment.label_url) {
      labelUrlByOrder.set(shipment.order_id, shipment.label_url);
      seenOrders.add(shipment.order_id);
    } else if (shipment.courier === "postex" && shipment.cn_number) {
      postexCnByOrder.set(shipment.order_id, shipment.cn_number);
      seenOrders.add(shipment.order_id);
    }
  }
  if (labelUrlByOrder.size === 0 && postexCnByOrder.size === 0) {
    return apiError(404, "NO_LABELS", "None of the selected orders have a courier label yet.");
  }

  const merged = await PDFDocument.create();

  async function appendPdf(bytes: ArrayBuffer) {
    try {
      const source = await PDFDocument.load(bytes);
      const pages = await merged.copyPages(source, source.getPageIndices());
      for (const page of pages) merged.addPage(page);
    } catch {
      // Skip bytes that aren't a valid PDF.
    }
  }

  for (const labelUrl of labelUrlByOrder.values()) {
    try {
      const response = await fetch(labelUrl);
      if (!response.ok) continue;
      await appendPdf(await response.arrayBuffer());
    } catch {
      // Skip labels that can't be downloaded.
    }
  }

  if (postexCnByOrder.size > 0) {
    const postex = await getConnectedPostExClient(supabase);
    if (postex) {
      const cnNumbers = [...postexCnByOrder.values()];
      for (let i = 0; i < cnNumbers.length; i += POSTEX_AIRWAY_BILL_CHUNK_SIZE) {
        const chunk = cnNumbers.slice(i, i + POSTEX_AIRWAY_BILL_CHUNK_SIZE);
        try {
          await appendPdf(await postex.getAirwayBillPdf(chunk));
        } catch {
          // Skip chunks PostEx can't produce an airway bill for.
        }
      }
    }
  }

  if (merged.getPageCount() === 0) {
    return apiError(502, "LABEL_FETCH_FAILED", "Could not download any of the selected courier labels.");
  }

  const pdfBytes = await merged.save();
  return new Response(Buffer.from(pdfBytes), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": "attachment; filename=courier-labels.pdf",
    },
  });
}
