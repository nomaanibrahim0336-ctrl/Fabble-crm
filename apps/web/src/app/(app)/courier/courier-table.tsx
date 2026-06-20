"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  COURIER_LABELS,
  COURIERS,
  SHIPMENT_STATUS_LABELS,
  SHIPMENT_STATUSES,
  type Courier,
  type ShipmentStatus,
} from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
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

import { BillingPanel } from "./billing-panel";
import { LoadsheetPanel } from "./loadsheet-panel";
import { RateCalculatorPanel } from "./rate-calculator-panel";

export interface ShipmentRow {
  id: string;
  order_id: string;
  courier: Courier;
  cn_number: string | null;
  label_url: string | null;
  cod_amount: number | string | null;
  status: ShipmentStatus | null;
  status_raw: string | null;
  delivered_at: string | null;
  returned_at: string | null;
  cod_settled: boolean;
  cod_settled_at: string | null;
  last_polled_at: string | null;
  created_at: string;
  orders: { order_number: string | null; shipping_name: string | null; shipping_city: string | null } | null;
}

const STATUS_BADGE_CLASS: Record<ShipmentStatus, string> = {
  booked: "border-transparent bg-purple-100 text-purple-800",
  picked: "border-transparent bg-indigo-100 text-indigo-800",
  in_transit: "border-transparent bg-sky-100 text-sky-800",
  out_for_delivery: "border-transparent bg-cyan-100 text-cyan-800",
  delivered: "border-transparent bg-green-100 text-green-800",
  failed_attempt: "border-transparent bg-orange-100 text-orange-800",
  return_initiated: "border-transparent bg-orange-100 text-orange-800",
  returned: "border-transparent bg-red-100 text-red-800",
  lost: "border-transparent bg-red-200 text-red-900",
  cancelled: "border-transparent bg-gray-200 text-gray-800",
};

const TABS = [
  { key: "all", label: "All shipments" },
  { key: "exceptions", label: "Exceptions" },
  { key: "action-required", label: "Action Required" },
  { key: "cod", label: "COD Reconciliation" },
  { key: "performance", label: "Performance" },
  { key: "billing", label: "Billing" },
  { key: "rate-calculator", label: "Rate Calculator" },
  { key: "loadsheets", label: "Load Sheets" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

function formatCurrency(value: number | string | null): string {
  if (value === null) return "—";
  const num = typeof value === "string" ? Number(value) : value;
  return Number.isNaN(num) ? "—" : `Rs ${num.toLocaleString("en-PK", { minimumFractionDigits: 0 })}`;
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString();
}

function daysSince(value: string): number {
  return Math.floor((Date.now() - new Date(value).getTime()) / (1000 * 60 * 60 * 24));
}

export function CourierTable({
  shipments,
  total,
  page,
  pageSize,
  filters,
  tab,
  canSettle,
  performance,
  actionRequired,
}: {
  shipments: ShipmentRow[];
  total: number;
  page: number;
  pageSize: number;
  filters: { status: string; courier: string; from?: string; to?: string };
  tab: TabKey;
  canSettle: boolean;
  /** Rendered instead of the shipments table when `tab === "performance"`. */
  performance?: React.ReactNode;
  /** Rendered instead of the shipments table when `tab === "action-required"`. */
  actionRequired?: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [status, setStatus] = React.useState(filters.status);
  const [courier, setCourier] = React.useState(filters.courier);
  const [dateFrom, setDateFrom] = React.useState(filters.from ?? "");
  const [dateTo, setDateTo] = React.useState(filters.to ?? "");
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [settling, setSettling] = React.useState(false);
  const [syncing, setSyncing] = React.useState(false);
  const [cancellingId, setCancellingId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  function updateParams(next: Record<string, string | undefined>) {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(next)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  function goToTab(nextTab: TabKey) {
    const params = new URLSearchParams(searchParams.toString());
    if (nextTab === "all") params.delete("tab");
    else params.set("tab", nextTab);
    params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  function goToPage(nextPage: number) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("page", String(nextPage));
    router.push(`${pathname}?${params.toString()}`);
  }

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function markSettled() {
    if (selected.size === 0) return;
    setError(null);
    setSettling(true);
    try {
      const response = await fetch("/api/shipments/cod-settle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shipment_ids: Array.from(selected) }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      setSelected(new Set());
      router.refresh();
    } catch {
      setError("Network error — please try again.");
    } finally {
      setSettling(false);
    }
  }

  async function syncNow() {
    setError(null);
    setSyncing(true);
    try {
      const response = await fetch("/api/shipments/sync", { method: "POST" });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      router.refresh();
    } catch {
      setError("Network error — please try again.");
    } finally {
      setSyncing(false);
    }
  }

  async function cancelShipment(id: string) {
    setError(null);
    setCancellingId(id);
    try {
      const response = await fetch(`/api/shipments/${id}/cancel`, { method: "POST" });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      router.refresh();
    } catch {
      setError("Network error — please try again.");
    } finally {
      setCancellingId(null);
    }
  }

  const showCheckboxes = tab === "cod" && canSettle;
  const unsettled = shipments.filter((s) => s.status === "delivered" && !s.cod_settled);
  const expectedTotal = unsettled.reduce((sum, s) => sum + (Number(s.cod_amount) || 0), 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Button
            key={t.key}
            type="button"
            size="sm"
            variant={tab === t.key ? "default" : "outline"}
            onClick={() => goToTab(t.key)}
          >
            {t.label}
          </Button>
        ))}
      </div>

      {tab === "performance" ? (
        <>
          <p className="text-sm text-muted-foreground">
            Delivery success rate, return rate and average delivery time per courier and city, over the last 90
            days.
          </p>
          {performance}
        </>
      ) : tab === "action-required" ? (
        actionRequired
      ) : tab === "billing" ? (
        <BillingPanel />
      ) : tab === "rate-calculator" ? (
        <RateCalculatorPanel />
      ) : tab === "loadsheets" ? (
        <LoadsheetPanel />
      ) : (
        <>
      {tab === "all" && (
        <div className="flex justify-end">
          <Button type="button" size="sm" variant="outline" disabled={syncing} onClick={syncNow}>
            {syncing ? "Syncing…" : "Sync now"}
          </Button>
        </div>
      )}

      {tab === "cod" && (
        <p className="text-sm text-muted-foreground">
          {unsettled.length} unsettled delivered shipment{unsettled.length === 1 ? "" : "s"} on this page —
          expected cash: <span className="font-medium text-foreground">{formatCurrency(expectedTotal)}</span>
        </p>
      )}

      {tab === "all" && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="courier-status">
              Status
            </label>
            <Select
              id="courier-status"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                updateParams({ status: e.target.value || undefined });
              }}
            >
              <option value="">All statuses</option>
              {SHIPMENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {SHIPMENT_STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="courier-courier">
              Courier
            </label>
            <Select
              id="courier-courier"
              value={courier}
              onChange={(e) => {
                setCourier(e.target.value);
                updateParams({ courier: e.target.value || undefined });
              }}
            >
              <option value="">All couriers</option>
              {COURIERS.map((c) => (
                <option key={c} value={c}>
                  {COURIER_LABELS[c]}
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="courier-date-from">
              Booked from
            </label>
            <Input
              id="courier-date-from"
              type="date"
              value={dateFrom}
              max={dateTo || undefined}
              onChange={(e) => {
                setDateFrom(e.target.value);
                updateParams({ from: e.target.value || undefined });
              }}
            />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="courier-date-to">
              Booked to
            </label>
            <Input
              id="courier-date-to"
              type="date"
              value={dateTo}
              min={dateFrom || undefined}
              onChange={(e) => {
                setDateTo(e.target.value);
                updateParams({ to: e.target.value || undefined });
              }}
            />
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {showCheckboxes && unsettled.length > 0 && (
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" disabled={selected.size === 0 || settling} onClick={markSettled}>
            {settling ? "Marking…" : `Mark ${selected.size || ""} settled`}
          </Button>
        </div>
      )}

      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              {showCheckboxes && <TableHead className="w-10" />}
              <TableHead>CN #</TableHead>
              <TableHead>Order</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Courier</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">COD amount</TableHead>
              <TableHead className="text-right">Days</TableHead>
              <TableHead>Booked</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {shipments.length === 0 ? (
              <TableRow>
                <TableCell colSpan={showCheckboxes ? 10 : 9} className="text-center text-sm text-muted-foreground">
                  No shipments found.
                </TableCell>
              </TableRow>
            ) : (
              shipments.map((shipment) => {
                const isUnsettled = shipment.status === "delivered" && !shipment.cod_settled;
                const canCancel =
                  shipment.courier === "leopards" &&
                  (shipment.status === "booked" || shipment.status === "picked");
                return (
                  <TableRow key={shipment.id}>
                    {showCheckboxes && (
                      <TableCell>
                        {isUnsettled && (
                          <input
                            type="checkbox"
                            checked={selected.has(shipment.id)}
                            onChange={() => toggleSelected(shipment.id)}
                            aria-label="Select for settlement"
                          />
                        )}
                      </TableCell>
                    )}
                    <TableCell className="font-medium">{shipment.cn_number ?? "—"}</TableCell>
                    <TableCell>
                      <Link href={`/orders/${shipment.order_id}`} className="hover:underline">
                        {shipment.orders?.order_number ?? shipment.order_id.slice(0, 8)}
                      </Link>
                    </TableCell>
                    <TableCell>
                      <div>{shipment.orders?.shipping_name ?? "—"}</div>
                      <div className="text-xs text-muted-foreground">{shipment.orders?.shipping_city ?? ""}</div>
                    </TableCell>
                    <TableCell>{COURIER_LABELS[shipment.courier]}</TableCell>
                    <TableCell>
                      {shipment.status ? (
                        <Badge className={STATUS_BADGE_CLASS[shipment.status]}>
                          {SHIPMENT_STATUS_LABELS[shipment.status]}
                        </Badge>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="text-right">{formatCurrency(shipment.cod_amount)}</TableCell>
                    <TableCell className="text-right text-muted-foreground">
                      {daysSince(shipment.created_at)}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{formatDate(shipment.created_at)}</TableCell>
                    <TableCell className="text-right">
                      {canCancel && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={cancellingId === shipment.id}
                          onClick={() => cancelShipment(shipment.id)}
                        >
                          {cancellingId === shipment.id ? "Cancelling…" : "Cancel"}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {total === 0
            ? "0 shipments"
            : `Showing ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`}
        </span>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" disabled={page <= 1} onClick={() => goToPage(page - 1)}>
            Previous
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => goToPage(page + 1)}
          >
            Next
          </Button>
        </div>
      </div>
        </>
      )}
    </div>
  );
}
