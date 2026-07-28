import { apiError, requireRole } from "@/lib/api-auth";
import { buildAirwayBillPdf } from "@/lib/courier-documents";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * POST /api/orders/bulk/labels — bulk-print airway bills / shipping slips
 * for selected orders (flyer stickers). Body: `{ order_ids: string[] }`.
 * Delegates PDF assembly to buildAirwayBillPdf (PostEx get-invoice + Leopards
 * slip_link, with payment-details recovery when the stored URL is missing).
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

  const postexCns: string[] = [];
  const leopardsCns: string[] = [];
  const seenOrders = new Set<string>();
  for (const shipment of shipments ?? []) {
    if (seenOrders.has(shipment.order_id)) continue;
    if (!shipment.cn_number) continue;
    seenOrders.add(shipment.order_id);
    if (shipment.courier === "postex") postexCns.push(shipment.cn_number);
    else if (shipment.courier === "leopards" || shipment.label_url) leopardsCns.push(shipment.cn_number);
  }

  if (postexCns.length === 0 && leopardsCns.length === 0) {
    return apiError(404, "NO_LABELS", "None of the selected orders have a courier airway bill yet.");
  }

  try {
    const { PDFDocument } = await import("pdf-lib");
    const merged = await PDFDocument.create();

    async function appendFromCourier(courier: "leopards" | "postex", cns: string[]) {
      if (cns.length === 0) return;
      const bytes = await buildAirwayBillPdf(supabase, courier, cns);
      const source = await PDFDocument.load(bytes);
      const pages = await merged.copyPages(source, source.getPageIndices());
      for (const page of pages) merged.addPage(page);
    }

    await appendFromCourier("leopards", leopardsCns);
    await appendFromCourier("postex", postexCns);

    if (merged.getPageCount() === 0) {
      return apiError(502, "LABEL_FETCH_FAILED", "Could not download any of the selected courier airway bills.");
    }

    const pdfBytes = await merged.save();
    return new Response(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": "attachment; filename=courier-airway-bills.pdf",
      },
    });
  } catch (err) {
    return apiError(502, "LABEL_FETCH_FAILED", err instanceof Error ? err.message : "Could not build airway bill PDF.");
  }
}
