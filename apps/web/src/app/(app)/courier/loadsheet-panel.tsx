"use client";

import * as React from "react";
import { toast } from "sonner";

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

interface HistoryRow {
  id: string;
  courier: "leopards" | "postex";
  externalId: string | null;
  cnNumbers: string[];
  shipmentCount: number;
  totalCod: number;
  riderName: string | null;
  riderCode: string | null;
  pickupAddress: string | null;
  createdAt: string;
  canRedownload: boolean;
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.target = "_blank";
  anchor.rel = "noreferrer";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Courier → Documents: the two portal printables for Leopards / PostEx.
 * 1) Airway bills — flyer stickers (get-invoice / slip_link)
 * 2) Load sheet — batch pickup performa + COD summary for the rider
 */
export function LoadsheetPanel() {
  const [courier, setCourier] = React.useState<"leopards" | "postex">("leopards");
  const [cnInput, setCnInput] = React.useState("");
  const [riderName, setRiderName] = React.useState("");
  const [riderCode, setRiderCode] = React.useState("");
  const [busy, setBusy] = React.useState<"awb" | "loadsheet" | "both" | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const [loadSheetId, setLoadSheetId] = React.useState<string | null>(null);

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

  const [history, setHistory] = React.useState<HistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = React.useState(false);
  const [historyError, setHistoryError] = React.useState<string | null>(null);

  const parseCnNumbers = React.useCallback(() => {
    return cnInput
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }, [cnInput]);

  const refreshHistory = React.useCallback(async () => {
    setHistoryError(null);
    setHistoryLoading(true);
    try {
      const response = await fetch(`/api/courier/loadsheet/history?courier=${courier}`);
      const payload = (await response.json().catch(() => null)) as
        | { sheets?: HistoryRow[]; error?: { message?: string } }
        | null;
      if (!response.ok) {
        setHistoryError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      setHistory(payload?.sheets ?? []);
    } catch {
      setHistoryError("Network error — please try again.");
    } finally {
      setHistoryLoading(false);
    }
  }, [courier]);

  React.useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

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

  function validateBatch(cnNumbers: string[]): string | null {
    if (cnNumbers.length === 0) return "Enter one or more CN numbers, separated by commas.";
    if (courier === "leopards" && (!riderName.trim() || !riderCode.trim())) {
      return "Enter the pickup rider's name and code — Leopards requires both for the load sheet.";
    }
    if (courier === "postex" && !postexPickupCode.trim()) {
      return (
        postexPickupError ??
        "PostEx pickup warehouse is not set. Open Settings → Integrations → PostEx → Pickup address."
      );
    }
    return null;
  }

  async function printAirwayBills(cnNumbers: string[]) {
    const response = await fetch("/api/courier/airway-bills", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cn_numbers: cnNumbers, courier }),
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
      throw new Error(payload?.error?.message ?? `Airway bills failed (${response.status}).`);
    }
    downloadBlob(await response.blob(), `${courier}-airway-bills.pdf`);
  }

  async function generateLoadSheet(cnNumbers: string[]): Promise<string | null> {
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
      throw new Error(payload?.error?.message ?? `Load sheet failed (${response.status}).`);
    }
    if (courier === "postex") {
      downloadBlob(await response.blob(), "postex-loadsheet.pdf");
      return null;
    }
    const payload = (await response.json().catch(() => null)) as { load_sheet_id?: string } | null;
    const id = payload?.load_sheet_id ?? null;
    if (id) {
      window.open(`/api/courier/loadsheet/${id}`, "_blank", "noopener,noreferrer");
    }
    return id;
  }

  async function runAction(kind: "awb" | "loadsheet" | "both") {
    const cnNumbers = parseCnNumbers();
    // Airway bills alone don't need rider/warehouse; load sheet / both do.
    const validation =
      kind === "awb"
        ? cnNumbers.length === 0
          ? "Enter one or more CN numbers, separated by commas."
          : null
        : validateBatch(cnNumbers);
    if (validation) {
      setError(validation);
      return;
    }
    setError(null);
    setStatus(null);
    setLoadSheetId(null);
    setBusy(kind);
    try {
      if (kind === "awb" || kind === "both") {
        await printAirwayBills(cnNumbers);
      }
      if (kind === "loadsheet" || kind === "both") {
        const id = await generateLoadSheet(cnNumbers);
        setLoadSheetId(id);
      }
      const doneMessage =
        kind === "awb"
          ? `Downloaded ${cnNumbers.length} airway bill(s) — put these behind / on the flyer.`
          : kind === "loadsheet"
            ? `Load sheet generated for ${cnNumbers.length} shipment(s) — hand this performa to the pickup rider.`
            : `Printed airway bills and load sheet for ${cnNumbers.length} shipment(s).`;
      setStatus(doneMessage);
      toast.success(doneMessage);
      await refreshHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    } finally {
      setBusy(null);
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

  function reuseHistory(row: HistoryRow) {
    setCnInput(row.cnNumbers.join(", "));
    if (row.riderName) setRiderName(row.riderName);
    if (row.riderCode) setRiderCode(row.riderCode);
    setStatus(`Loaded ${row.shipmentCount} CN(s) from ${new Date(row.createdAt).toLocaleString()}.`);
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h2 className="text-base font-semibold text-foreground">Courier documents</h2>
        <p className="text-sm text-muted-foreground">
          Same two printables as the Leopards / PostEx portals:
        </p>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>
            <span className="font-medium text-foreground">Airway bills</span> — individual shipping slips for the flyer
            (PostEx <code className="text-xs">get-invoice</code> / Leopards slip).
          </li>
          <li>
            <span className="font-medium text-foreground">Load sheet</span> — batch pickup performa with shipment list and
            COD summary for the rider.
          </li>
        </ol>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {status && !error && <p className="text-sm text-foreground">{status}</p>}

      <div className="space-y-1">
        <label className="text-xs text-muted-foreground" htmlFor="documents-courier">
          Courier
        </label>
        <Select
          id="documents-courier"
          value={courier}
          className="max-w-[10rem]"
          onChange={(e) => {
            setCourier(e.target.value as "leopards" | "postex");
            setPendingShipments(null);
            setPendingError(null);
            setLoadSheetId(null);
            setStatus(null);
          }}
        >
          <option value="leopards">Leopards</option>
          <option value="postex">PostEx</option>
        </Select>
      </div>

      <div className="space-y-2 rounded-md border p-4">
        <p className="text-sm font-medium">Find shipments by date range (booked, not yet on a load sheet)</p>
        <p className="text-xs text-muted-foreground">
          {courier === "postex"
            ? "PostEx un-booked orders for this range, with running COD total."
            : "Local Leopards shipments still booked (and not yet stamped on a load sheet), with running COD total."}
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

      <div className="space-y-3 rounded-md border p-4">
        <p className="text-sm font-medium">Selected consignments</p>
        <Input
          placeholder="CN / tracking numbers, comma or space-separated"
          value={cnInput}
          onChange={(e) => setCnInput(e.target.value)}
          className="max-w-xl"
        />
        {courier === "leopards" && (
          <div className="flex flex-wrap gap-2">
            <Input
              placeholder="Rider name (required for load sheet)"
              value={riderName}
              onChange={(e) => setRiderName(e.target.value)}
              className="max-w-[14rem]"
            />
            <Input
              placeholder="Rider code (required for load sheet)"
              value={riderCode}
              onChange={(e) => setRiderCode(e.target.value)}
              className="max-w-[14rem]"
            />
          </div>
        )}
        {courier === "postex" && (
          <div className="space-y-1 rounded-md border border-dashed p-3 text-sm">
            <p className="font-medium">Pickup warehouse (for load sheet)</p>
            {postexPickupLoading ? (
              <p className="text-muted-foreground">Loading from PostEx…</p>
            ) : postexPickupError ? (
              <p className="text-destructive">{postexPickupError}</p>
            ) : postexPickupOptions.length > 1 ? (
              <Select id="documents-postex-pickup" value={postexPickupCode} onChange={(e) => setPostexPickupCode(e.target.value)}>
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
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void runAction("awb")}>
            {busy === "awb" ? "Printing…" : "1. Print airway bills"}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void runAction("loadsheet")}>
            {busy === "loadsheet" ? "Generating…" : "2. Generate load sheet"}
          </Button>
          <Button type="button" size="sm" disabled={busy !== null} onClick={() => void runAction("both")}>
            {busy === "both" ? "Working…" : "Print both (AWB + load sheet)"}
          </Button>
        </div>

        {loadSheetId && (
          <p className="text-sm">
            Leopards load sheet <span className="font-medium">#{loadSheetId}</span>{" "}
            <a className="underline" href={`/api/courier/loadsheet/${loadSheetId}`} target="_blank" rel="noreferrer">
              Download again
            </a>
          </p>
        )}
      </div>

      <div className="space-y-2 rounded-md border p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-medium">Load sheet history</p>
          <Button type="button" size="sm" variant="outline" disabled={historyLoading} onClick={() => void refreshHistory()}>
            {historyLoading ? "Refreshing…" : "Refresh"}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Past batch performas. Leopards sheets can be re-downloaded by ID; PostEx has no durable sheet id — reuse the CNs
          and regenerate.
        </p>
        {historyError && (
          <p role="alert" className="text-sm text-destructive">
            {historyError}
          </p>
        )}
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Shipments</TableHead>
                <TableHead className="text-right">COD total</TableHead>
                <TableHead>Sheet</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {history.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-sm text-muted-foreground">
                    {historyLoading ? "Loading…" : "No load sheets generated yet."}
                  </TableCell>
                </TableRow>
              ) : (
                history.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="text-sm text-muted-foreground">
                      {new Date(row.createdAt).toLocaleString()}
                    </TableCell>
                    <TableCell className="font-medium">{row.shipmentCount}</TableCell>
                    <TableCell className="text-right">{row.totalCod}</TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {row.externalId ? `#${row.externalId}` : "PostEx (no id)"}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        <Button type="button" size="sm" variant="outline" onClick={() => reuseHistory(row)}>
                          Reuse CNs
                        </Button>
                        {row.canRedownload && row.externalId ? (
                          <Button asChild type="button" size="sm" variant="outline">
                            <a href={`/api/courier/loadsheet/${row.externalId}`} target="_blank" rel="noreferrer">
                              Download
                            </a>
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
  );
}
