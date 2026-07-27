"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

interface PendingPickupShipment {
  cnNumber: string;
  orderRef: string;
  codAmount: number;
  bookingDate: string;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * "Load Sheets" tab: bundles CNs into a printable pickup manifest. Leopards
 * returns a load-sheet ID (fetched from `/api/courier/loadsheet/:id`);
 * PostEx returns the PDF directly from the same POST — both flows are
 * handled here behind one courier selector.
 */
export function LoadsheetPanel() {
  const [courier, setCourier] = React.useState<"leopards" | "postex">("leopards");
  const [cnInput, setCnInput] = React.useState("");
  const [riderName, setRiderName] = React.useState("");
  const [riderCode, setRiderCode] = React.useState("");
  const [loadSheetId, setLoadSheetId] = React.useState<string | null>(null);
  const [pdfUrl, setPdfUrl] = React.useState<string | null>(null);
  const [generating, setGenerating] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [rangeFrom, setRangeFrom] = React.useState(() => isoDate(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)));
  const [rangeTo, setRangeTo] = React.useState(() => isoDate(new Date()));
  const [pendingShipments, setPendingShipments] = React.useState<PendingPickupShipment[] | null>(null);
  const [pendingTotalAmount, setPendingTotalAmount] = React.useState(0);
  const [pendingLoading, setPendingLoading] = React.useState(false);
  const [pendingError, setPendingError] = React.useState<string | null>(null);

  const [postexPickupCode, setPostexPickupCode] = React.useState("");
  const [postexPickupOptions, setPostexPickupOptions] = React.useState<
    { addressCode: string; cityName: string; address: string }[]
  >([]);
  const [postexPickupLoading, setPostexPickupLoading] = React.useState(false);
  const [postexPickupError, setPostexPickupError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (courier !== "postex") return;
    let cancelled = false;
    (async () => {
      setPostexPickupError(null);
      setPostexPickupLoading(true);
      try {
        const [pickupRes, accountRes] = await Promise.all([
          fetch("/api/courier/postex/booking-pickup"),
          fetch("/api/courier/account"),
        ]);
        const pickupPayload = (await pickupRes.json().catch(() => null)) as {
          addressCode?: string;
          error?: { message?: string };
        } | null;
        const accountPayload = (await accountRes.json().catch(() => null)) as {
          postex_pickup_addresses?: { addressCode: string; cityName: string; address: string }[];
        } | null;
        if (cancelled) return;
        if (!pickupRes.ok) {
          setPostexPickupError(pickupPayload?.error?.message ?? "Could not load PostEx pickup warehouse.");
          setPostexPickupOptions([]);
          setPostexPickupCode("");
          return;
        }
        const options = accountPayload?.postex_pickup_addresses ?? [];
        setPostexPickupOptions(options);
        const code = pickupPayload?.addressCode ?? "";
        setPostexPickupCode(code || options[0]?.addressCode || "");
      } catch {
        if (!cancelled) setPostexPickupError("Network error — please try again.");
      } finally {
        if (!cancelled) setPostexPickupLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [courier]);

  async function generate() {
    const cnNumbers = cnInput
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (cnNumbers.length === 0) {
      setError("Enter one or more CN numbers, separated by commas.");
      return;
    }
    // Leopards' own official plugin refuses to submit without these — they're
    // real values the merchant enters (the pickup rider's name and an
    // internal code), not a magic default. Sending a placeholder like "self"
    // here previously failed against the real API.
    if (courier === "leopards" && (!riderName.trim() || !riderCode.trim())) {
      setError("Enter the pickup rider's name and code — Leopards requires both to generate a load sheet.");
      return;
    }
    if (courier === "postex" && !postexPickupCode.trim()) {
      setError(
        postexPickupError ??
          "PostEx pickup warehouse is not set. Open Settings → Integrations → PostEx → Pickup address.",
      );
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
          ...(courier === "leopards" ? { courier_name: riderName.trim(), courier_code: riderCode.trim() } : {}),
          ...(courier === "postex" && postexPickupCode.trim() ? { pickup_address: postexPickupCode.trim() } : {}),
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

  async function loadPendingShipments() {
    setPendingError(null);
    setPendingShipments(null);
    setPendingLoading(true);
    try {
      const response = await fetch(
        `/api/courier/pending-pickup?courier=${courier}&from=${encodeURIComponent(rangeFrom)}&to=${encodeURIComponent(rangeTo)}`,
      );
      const payload = (await response.json().catch(() => null)) as
        | { shipments?: PendingPickupShipment[]; totalAmount?: number; error?: { message?: string } }
        | null;
      if (!response.ok) {
        setPendingError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      setPendingShipments(payload?.shipments ?? []);
      setPendingTotalAmount(payload?.totalAmount ?? 0);
    } catch {
      setPendingError("Network error — please try again.");
    } finally {
      setPendingLoading(false);
    }
  }

  function useThesePendingShipments() {
    if (!pendingShipments || pendingShipments.length === 0) return;
    setCnInput(pendingShipments.map((s) => s.cnNumber).join(", "));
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

      <div className="space-y-1">
        <label className="text-xs text-muted-foreground" htmlFor="loadsheet-courier">
          Courier
        </label>
        <Select
          id="loadsheet-courier"
          value={courier}
          className="max-w-[10rem]"
          onChange={(e) => {
            setCourier(e.target.value as "leopards" | "postex");
            setPendingShipments(null);
            setPendingError(null);
          }}
        >
          <option value="leopards">Leopards</option>
          <option value="postex">PostEx</option>
        </Select>
      </div>

      <div className="space-y-2 rounded-md border p-4">
        <p className="text-sm font-medium">Find shipments by date range (booked, not yet picked up)</p>
        <p className="text-xs text-muted-foreground">
          {courier === "postex"
            ? "PostEx's own \"un-booked orders\" list for this date range, with a running total — pick a batch here instead of typing individual CN numbers."
            : "Our own records of what's still booked with Leopards for this date range, with a running total — pick a batch here instead of typing individual CN numbers. Run \"Refresh tracking\" first on any shipment you suspect has moved on, since this reflects our last-known status, not a live Leopards lookup."}
        </p>
        {pendingError && (
          <p role="alert" className="text-sm text-destructive">
            {pendingError}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Input type="date" value={rangeFrom} onChange={(e) => setRangeFrom(e.target.value)} className="max-w-[10rem]" />
          <span className="text-sm text-muted-foreground">to</span>
          <Input type="date" value={rangeTo} onChange={(e) => setRangeTo(e.target.value)} className="max-w-[10rem]" />
          <Button type="button" size="sm" variant="outline" disabled={pendingLoading} onClick={loadPendingShipments}>
            {pendingLoading ? "Loading…" : "Find shipments"}
          </Button>
        </div>

        {pendingShipments && (
          <div className="space-y-2">
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>CN #</TableHead>
                    <TableHead>Booking date</TableHead>
                    <TableHead className="text-right">COD amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pendingShipments.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={3} className="text-center text-sm text-muted-foreground">
                        Nothing booked-but-not-picked in that range.
                      </TableCell>
                    </TableRow>
                  ) : (
                    pendingShipments.map((s) => (
                      <TableRow key={s.cnNumber}>
                        <TableCell className="font-medium">{s.cnNumber}</TableCell>
                        <TableCell className="text-sm text-muted-foreground">{s.bookingDate || "—"}</TableCell>
                        <TableCell className="text-right">{s.codAmount}</TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
            {pendingShipments.length > 0 && (
              <div className="flex items-center justify-between text-sm">
                <p>
                  <span className="font-medium">{pendingShipments.length}</span> shipment
                  {pendingShipments.length === 1 ? "" : "s"} · total COD{" "}
                  <span className="font-medium">{pendingTotalAmount}</span>
                </p>
                <Button type="button" size="sm" onClick={useThesePendingShipments}>
                  Use these {pendingShipments.length} shipments below
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <Input
          placeholder="CN / tracking numbers, comma or space-separated"
          value={cnInput}
          onChange={(e) => setCnInput(e.target.value)}
          className="max-w-lg"
        />
        {courier === "leopards" && (
          <>
            <Input
              placeholder="Rider name (required)"
              value={riderName}
              onChange={(e) => setRiderName(e.target.value)}
              className="max-w-[10rem]"
            />
            <Input
              placeholder="Rider code (required)"
              value={riderCode}
              onChange={(e) => setRiderCode(e.target.value)}
              className="max-w-[10rem]"
            />
          </>
        )}
        {courier === "postex" && (
          <div className="space-y-1 rounded-md border border-dashed p-3 text-sm">
            <p className="font-medium">Pickup warehouse (automatic)</p>
            {postexPickupLoading ? (
              <p className="text-muted-foreground">Loading from PostEx…</p>
            ) : postexPickupError ? (
              <p className="text-destructive">{postexPickupError}</p>
            ) : postexPickupOptions.length > 1 ? (
              <Select
                id="loadsheet-postex-pickup"
                value={postexPickupCode}
                onChange={(e) => setPostexPickupCode(e.target.value)}
              >
                {postexPickupOptions.map((a) => (
                  <option key={a.addressCode} value={a.addressCode}>
                    {a.addressCode} — {a.cityName}
                  </option>
                ))}
              </Select>
            ) : postexPickupCode ? (
              <p className="text-muted-foreground">
                Code <span className="font-mono text-foreground">{postexPickupCode}</span>
                {postexPickupOptions[0]?.cityName ? ` · ${postexPickupOptions[0].cityName}` : ""}
                {postexPickupOptions[0]?.address ? (
                  <>
                    {" "}
                    · <span className="text-foreground">{postexPickupOptions[0].address}</span>
                  </>
                ) : null}
              </p>
            ) : (
              <p className="text-muted-foreground">No pickup warehouse configured.</p>
            )}
            <p className="text-xs text-muted-foreground">
              Same warehouse as booking (Settings → Integrations → PostEx). Load sheets use the warehouse address label
              from PostEx (shown above), not the numeric code alone.
            </p>
          </div>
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
