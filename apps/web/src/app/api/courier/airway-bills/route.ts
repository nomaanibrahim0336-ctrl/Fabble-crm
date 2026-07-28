import { apiError, requireRole } from "@/lib/api-auth";
import { buildAirwayBillPdf, type DocumentsCourier } from "@/lib/courier-documents";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const MAX_CN_NUMBERS = 200;

/**
 * POST /api/courier/airway-bills — printable flyer stickers (airway bills /
 * shipping slips) for a batch of CNs. Body:
 * `{ cn_numbers: string[], courier: "leopards" | "postex" }`.
 *
 * Returns a single merged `application/pdf`. This is document #1 in the
 * portal pair (airway bill behind the flyer); document #2 is the load sheet
 * at POST /api/courier/loadsheet.
 */
export async function POST(request: Request) {
  const check = await requireRole("orders.write");
  if (!check.ok) return check.response;

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const cnNumbers = body?.cn_numbers;
  if (!Array.isArray(cnNumbers) || cnNumbers.length === 0 || !cnNumbers.every((cn) => typeof cn === "string")) {
    return apiError(400, "INVALID_BODY", "'cn_numbers' must be a non-empty array of strings.");
  }
  if (cnNumbers.length > MAX_CN_NUMBERS) {
    return apiError(400, "TOO_MANY_CN", `An airway-bill batch can include at most ${MAX_CN_NUMBERS} consignments.`);
  }

  const courier: DocumentsCourier = body?.courier === "postex" ? "postex" : "leopards";
  const supabase = createClient();

  try {
    const pdf = await buildAirwayBillPdf(supabase, courier, cnNumbers as string[]);
    return new Response(Buffer.from(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${courier}-airway-bills.pdf"`,
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to generate airway bills.";
    if (message.includes("not connected")) {
      return apiError(503, "COURIER_UNAVAILABLE", message);
    }
    return apiError(502, "COURIER_ERROR", message);
  }
}
