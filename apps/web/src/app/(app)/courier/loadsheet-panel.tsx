"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

/**
 * "Load Sheets" tab: bundles CNs into a printable pickup manifest. Leopards
 * returns a load-sheet ID (fetched from `/api/courier/loadsheet/:id`);
 * PostEx returns the PDF directly from the same POST — both flows are
 * handled here behind one courier selector.
 */
export function LoadsheetPanel() {
  const [courier, setCourier] = React.useState<"leopards" | "postex">("leopards");
  const [cnInput, setCnInput] = React.useState("");
  const [pickupAddress, setPickupAddress] = React.useState("");
  const [loadSheetId, setLoadSheetId] = React.useState<string | null>(null);
  const [pdfUrl, setPdfUrl] = React.useState<string | null>(null);
  const [generating, setGenerating] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function generate() {
    const cnNumbers = cnInput
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (cnNumbers.length === 0) {
      setError("Enter one or more CN numbers, separated by commas.");
      return;
    }
    setError(null);
    setLoadSheetId(null);
    if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    setPdfUrl(null);
    setGenerating(true);
    try {
      const response = await fetch("/api/courier/loadsheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cn_numbers: cnNumbers,
          courier,
          ...(courier === "postex" && pickupAddress.trim() ? { pickup_address: pickupAddress.trim() } : {}),
        }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      if (courier === "postex") {
        const blob = await response.blob();
        setPdfUrl(URL.createObjectURL(blob));
      } else {
        const payload = (await response.json().catch(() => null)) as { load_sheet_id?: string } | null;
        setLoadSheetId(payload?.load_sheet_id ?? null);
      }
    } catch {
      setError("Network error — please try again.");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Bundle a batch of consignments into a load sheet — the manifest handed to the pickup rider — then print it.
      </p>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-2">
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor="loadsheet-courier">
            Courier
          </label>
          <Select
            id="loadsheet-courier"
            value={courier}
            onChange={(e) => setCourier(e.target.value as "leopards" | "postex")}
          >
            <option value="leopards">Leopards</option>
            <option value="postex">PostEx</option>
          </Select>
        </div>
        <Input
          placeholder="CN / tracking numbers, comma or space-separated"
          value={cnInput}
          onChange={(e) => setCnInput(e.target.value)}
          className="max-w-lg"
        />
        {courier === "postex" && (
          <Input
            placeholder="Pickup address (optional)"
            value={pickupAddress}
            onChange={(e) => setPickupAddress(e.target.value)}
            className="max-w-xs"
          />
        )}
        <Button type="button" size="sm" disabled={generating} onClick={generate}>
          {generating ? "Generating…" : "Generate load sheet"}
        </Button>
      </div>

      {loadSheetId && (
        <div className="rounded-md border p-4 text-sm">
          <p>
            Load sheet <span className="font-medium">#{loadSheetId}</span> generated.
          </p>
          <Button asChild type="button" size="sm" variant="outline" className="mt-2">
            <a href={`/api/courier/loadsheet/${loadSheetId}`} target="_blank" rel="noreferrer">
              Download PDF
            </a>
          </Button>
        </div>
      )}

      {pdfUrl && (
        <div className="rounded-md border p-4 text-sm">
          <p>PostEx load sheet generated.</p>
          <Button asChild type="button" size="sm" variant="outline" className="mt-2">
            <a href={pdfUrl} target="_blank" rel="noreferrer" download="postex-loadsheet.pdf">
              Download PDF
            </a>
          </Button>
        </div>
      )}
    </div>
  );
}
