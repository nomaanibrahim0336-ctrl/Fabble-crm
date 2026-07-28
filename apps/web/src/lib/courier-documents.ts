import { PDFDocument } from "pdf-lib";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getConnectedLeopardsClient, getConnectedPostExClient } from "@fabble/couriers";

const POSTEX_AIRWAY_BILL_CHUNK_SIZE = 10;

export type DocumentsCourier = "leopards" | "postex";

/**
 * Builds a single merged PDF of airway bills / shipping slips (flyer stickers)
 * for the given CN numbers. PostEx uses get-invoice (max 10 per call).
 * Leopards uses stored label_url, then recovers missing slips via getPaymentDetails.
 */
export async function buildAirwayBillPdf(
  supabase: SupabaseClient,
  courier: DocumentsCourier,
  cnNumbers: string[],
): Promise<Uint8Array> {
  const unique = [...new Set(cnNumbers.map((cn) => cn.trim()).filter(Boolean))];
  if (unique.length === 0) {
    throw new Error("At least one consignment number is required.");
  }

  const merged = await PDFDocument.create();

  async function appendPdf(bytes: ArrayBuffer | Uint8Array) {
    try {
      const source = await PDFDocument.load(bytes);
      const pages = await merged.copyPages(source, source.getPageIndices());
      for (const page of pages) merged.addPage(page);
    } catch {
      // Skip bytes that aren't a valid PDF.
    }
  }

  if (courier === "postex") {
    const postex = await getConnectedPostExClient(supabase);
    if (!postex) throw new Error("PostEx is not connected. Connect it in Settings → Integrations.");
    for (let i = 0; i < unique.length; i += POSTEX_AIRWAY_BILL_CHUNK_SIZE) {
      const chunk = unique.slice(i, i + POSTEX_AIRWAY_BILL_CHUNK_SIZE);
      try {
        await appendPdf(await postex.getAirwayBillPdf(chunk));
      } catch {
        // Skip chunks PostEx can't produce.
      }
    }
  } else {
    const { data: shipments } = await supabase
      .from("shipments")
      .select("cn_number, label_url")
      .eq("courier", "leopards")
      .in("cn_number", unique);

    const labelByCn = new Map<string, string>();
    for (const row of shipments ?? []) {
      if (row.cn_number && row.label_url) labelByCn.set(row.cn_number, row.label_url);
    }

    const missing = unique.filter((cn) => !labelByCn.has(cn));
    if (missing.length > 0) {
      const leopards = await getConnectedLeopardsClient(supabase);
      if (leopards) {
        try {
          const payments = await leopards.getPaymentDetails(missing);
          const recovered: { cn: string; url: string }[] = [];
          for (const payment of payments) {
            if (payment.slipLink) {
              labelByCn.set(payment.cnNumber, payment.slipLink);
              recovered.push({ cn: payment.cnNumber, url: payment.slipLink });
            }
          }
          // Persist recovered URLs so the next print is instant.
          await Promise.all(
            recovered.map((item) =>
              supabase.from("shipments").update({ label_url: item.url }).eq("courier", "leopards").eq("cn_number", item.cn),
            ),
          );
        } catch {
          // Fall through with whatever label URLs we already had.
        }
      }
    }

    for (const cn of unique) {
      const url = labelByCn.get(cn);
      if (!url) continue;
      try {
        const response = await fetch(url);
        if (!response.ok) continue;
        await appendPdf(await response.arrayBuffer());
      } catch {
        // Skip unreachable slips.
      }
    }
  }

  if (merged.getPageCount() === 0) {
    throw new Error("Could not download any airway bills for the selected consignments.");
  }

  return merged.save();
}

/** Sum COD for the given CNs (for load-sheet history). */
export async function sumCodForCnNumbers(
  supabase: SupabaseClient,
  courier: DocumentsCourier,
  cnNumbers: string[],
): Promise<number> {
  const { data } = await supabase
    .from("shipments")
    .select("cod_amount")
    .eq("courier", courier)
    .in("cn_number", cnNumbers);
  return (data ?? []).reduce((sum, row) => sum + Number(row.cod_amount ?? 0), 0);
}
