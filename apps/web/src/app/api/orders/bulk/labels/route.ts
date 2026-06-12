import { PDFDocument } from "pdf-lib";

import { apiError, requireRole } from "@/lib/api-auth";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/orders/bulk/labels — bulk-print courier labels (spec 6.2).
 *
 * Body: `{ order_ids: string[] }`. Looks up the most recent shipment label
 * for each order, downloads each label PDF and merges them into a single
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
    .select("order_id, label_url, created_at")
    .in("order_id", orderIds as string[])
    .not("label_url", "is", null)
    .order("created_at", { ascending: false });
  if (error) return apiError(500, "DB_ERROR", error.message);

  const labelByOrder = new Map<string, string>();
  for (const shipment of shipments ?? []) {
    if (!shipment.label_url || labelByOrder.has(shipment.order_id)) continue;
    labelByOrder.set(shipment.order_id, shipment.label_url);
  }
  if (labelByOrder.size === 0) {
    return apiError(404, "NO_LABELS", "None of the selected orders have a courier label yet.");
  }

  const merged = await PDFDocument.create();
  for (const labelUrl of labelByOrder.values()) {
    try {
      const response = await fetch(labelUrl);
      if (!response.ok) continue;
      const bytes = await response.arrayBuffer();
      const source = await PDFDocument.load(bytes);
      const pages = await merged.copyPages(source, source.getPageIndices());
      for (const page of pages) merged.addPage(page);
    } catch {
      // Skip labels that can't be downloaded or aren't valid PDFs.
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
