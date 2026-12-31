"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { SlidingTabs } from "@/components/ui/sliding-tabs";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ThunderLoader } from "@/components/ui/thunder-loader";
import { type BookableCourier } from "@fabble/couriers";
import { formatCurrency, formatDate } from "@/lib/format";
import { postJson } from "@/lib/http";

interface AddShipmentForm {
  order_ref: string;
  courier: BookableCourier;
  cod_amount: string;
  weight_grams: string;
  customer_address: string;
  customer_phone: string;
  customer_city: string;
  shipper_name: string;
  shipper_phone: string;
  shipper_address: string;
  shipper_city: string;
}

const BOOKABLE_COURIERS: BookableCourier[] = ["leopards", "postex", "tcs", "trax"];

const EMPTY_ADD_FORM: AddShipmentForm = {
  order_ref: "",
  courier: "leopards",
  cod_amount: "",
  weight_grams: "",
  customer_address: "",
  customer_phone: "",
  customer_city: "",
  shipper_name: "",
  shipper_phone: "",
  shipper_address: "",
  shipper_city: "",
};

interface EditShipmentForm {
  courier: Courier;
  cn_number: string;
  status: ShipmentStatus | "";
  cod_amount: string;
  weight_grams: string;
  customer_address: string;
  customer_phone: string;
  customer_city: string;
  shipper_name: string;
  shipper_phone: string;
  shipper_address: string;
  shipper_city: string;
}

const EMPTY_EDIT_FORM: EditShipmentForm = {
  courier: "leopards",
  cn_number: "",
  status: "",
  cod_amount: "",
  weight_grams: "",
  customer_address: "",
  customer_phone: "",
  customer_city: "",
  shipper_name: "",
  shipper_phone: "",
  shipper_address: "",
  shipper_city: "",
};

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
  weight_grams: number | null;
  status: ShipmentStatus | null;
  status_raw: string | null;
  delivered_at: string | null;
  returned_at: string | null;
  cod_settled: boolean;
  cod_settled_at: string | null;
  last_polled_at: string | null;
  created_at: string;
  customer_address: string | null;
  customer_phone: string | null;
  customer_city: string | null;
  shipper_name: string | null;
  shipper_phone: string | null;
  shipper_address: string | null;
  shipper_city: string | null;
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
  { key: "rate-calculator", label: "Rate Calculator (Leopards)" },
  { key: "loadsheets", label: "Documents" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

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
  canWrite,
  canDelete,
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
  canWrite: boolean;
  canDelete: boolean;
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

  const [addOpen, setAddOpen] = React.useState(false);
  const [addForm, setAddForm] = React.useState<AddShipmentForm>(EMPTY_ADD_FORM);

  const [editTarget, setEditTarget] = React.useState<ShipmentRow | null>(null);
  const [editForm, setEditForm] = React.useState<EditShipmentForm>(EMPTY_EDIT_FORM);

  const [deleteTarget, setDeleteTarget] = React.useState<ShipmentRow | null>(null);

  const [pending, setPending] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  function openEdit(shipment: ShipmentRow) {
    setFormError(null);
    setEditForm({
      courier: shipment.courier,
      cn_number: shipment.cn_number ?? "",
      status: shipment.status ?? "",
      cod_amount: shipment.cod_amount === null ? "" : String(shipment.cod_amount),
      weight_grams: shipment.weight_grams === null ? "" : String(shipment.weight_grams),
      customer_address: shipment.customer_address ?? "",
      customer_phone: shipment.customer_phone ?? "",
      customer_city: shipment.customer_city ?? "",
      shipper_name: shipment.shipper_name ?? "",
      shipper_phone: shipment.shipper_phone ?? "",
      shipper_address: shipment.shipper_address ?? "",
      shipper_city: shipment.shipper_city ?? "",
    });
    setEditTarget(shipment);
  }

  async function submitAdd(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!addForm.order_ref.trim()) {
      setFormError("Order number or id is required.");
      return;
    }
    setFormError(null);
    setPending(true);
    const result = await postJson("/api/shipments", "POST", {
      order_ref: addForm.order_ref.trim(),
      courier: addForm.courier,
      ...(addForm.cod_amount !== "" ? { cod_amount: Number(addForm.cod_amount) } : {}),
      ...(addForm.weight_grams !== "" ? { weight_grams: Number(addForm.weight_grams) } : {}),
      customer_address: addForm.customer_address.trim() || null,
      customer_phone: addForm.customer_phone.trim() || null,
      customer_city: addForm.customer_city.trim() || null,
      shipper_name: addForm.shipper_name.trim() || null,
      shipper_phone: addForm.shipper_phone.trim() || null,
      shipper_address: addForm.shipper_address.trim() || null,
      shipper_city: addForm.shipper_city.trim() || null,
    });
    setPending(false);
    if (!result.ok) {
      const message = result.error ?? "Something went wrong.";
      setFormError(message);
      toast.error(message);
      return;
    }
    toast.success("Shipment booked.");
    setAddOpen(false);
    setAddForm(EMPTY_ADD_FORM);
    router.refresh();
  }

  async function submitEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editTarget) return;
    setFormError(null);
    setPending(true);
    const result = await postJson(`/api/shipments/${editTarget.id}`, "PATCH", {
      courier: editForm.courier,
      cn_number: editForm.cn_number.trim() || null,
      status: editForm.status || null,
      cod_amount: editForm.cod_amount === "" ? null : Number(editForm.cod_amount),
      weight_grams: editForm.weight_grams === "" ? null : Number(editForm.weight_grams),
      customer_address: editForm.customer_address.trim() || null,
      customer_phone: editForm.customer_phone.trim() || null,
      customer_city: editForm.customer_city.trim() || null,
      shipper_name: editForm.shipper_name.trim() || null,
      shipper_phone: editForm.shipper_phone.trim() || null,
      shipper_address: editForm.shipper_address.trim() || null,
      shipper_city: editForm.shipper_city.trim() || null,
    });
    setPending(false);
    if (!result.ok) {
      const message = result.error ?? "Something went wrong.";
      setFormError(message);
      toast.error(message);
      return;
    }
    toast.success("Shipment updated.");
    setEditTarget(null);
    router.refresh();
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setPending(true);
    setFormError(null);
    const result = await postJson(`/api/shipments/${deleteTarget.id}`, "DELETE");
    setPending(false);
    if (!result.ok) {
      const message = result.error ?? "Something went wrong.";
      setFormError(message);
      toast.error(message);
      return;
    }
    toast.success("Shipment deleted.");
    setDeleteTarget(null);
    router.refresh();
  }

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
    const result = await postJson("/api/shipments/cod-settle", "POST", { shipment_ids: Array.from(selected) });
    setSettling(false);
    if (!result.ok) {
      const message = result.error ?? "Something went wrong.";
      setError(message);
      toast.error(message);
      return;
    }
    toast.success("Marked as COD settled.");
    setSelected(new Set());
    router.refresh();
  }

  async function syncNow() {
    setError(null);
    setSyncing(true);
    const result = await postJson("/api/shipments/sync", "POST");
    setSyncing(false);
    if (!result.ok) {
      const message = result.error ?? "Something went wrong.";
      setError(message);
      toast.error(message);
      return;
    }
    const payload = result.data as {
      scanned?: number;
      updated?: number;
      imported?: number;
      couriers?: { courier: string; scanned: number; updated: number; imported?: number; error?: string }[];
    };
    const couriers = payload.couriers ?? [];
    if (couriers.length === 0) {
      toast.info("Sync finished — no courier integrations ran.");
    } else {
      const summary = couriers
        .map((c) => {
          const base = `${COURIER_LABELS[c.courier as Courier] ?? c.courier}: ${c.scanned} scanned, ${c.updated} updated, ${c.imported ?? 0} imported`;
          return c.error ? `${base} (${c.error})` : base;
        })
        .join(" · ");
      const anyError = couriers.some((c) => c.error);
      const anyChange = (payload.updated ?? 0) > 0 || (payload.imported ?? 0) > 0;
      if (anyError) toast.warning(summary);
      else if (anyChange) toast.success(summary);
      else toast.info(`${summary} — already up to date.`);
    }
    router.refresh();
  }

  async function cancelShipment(id: string) {
    setError(null);
    setCancellingId(id);
    const result = await postJson(`/api/shipments/${id}/cancel`, "POST");
    setCancellingId(null);
    if (!result.ok) {
      setError(result.error ?? "Something went wrong.");
      return;
    }
    router.refresh();
  }

  const isCancellable = React.useCallback(
    (s: ShipmentRow) =>
      (s.courier === "leopards" || s.courier === "postex") &&
      (s.status === "booked" || s.status === "picked") &&
      !!s.cn_number,
    [],
  );

  async function bulkCancel() {
    // Guard against a stale cross-tab selection: only submit ids that are
    // actually cancellable on the current page.
    const cancellableIds = new Set(shipments.filter(isCancellable).map((s) => s.id));
    const ids = Array.from(selected).filter((id) => cancellableIds.has(id));
    if (ids.length === 0) return;
    setError(null);
    setSettling(true);
    const result = await postJson("/api/shipments/bulk/cancel", "POST", { shipment_ids: ids });
    setSettling(false);
    if (!result.ok) {
      const message = result.error ?? "Something went wrong.";
      setError(message);
      toast.error(message);
      return;
    }
    const failed = (result.data as { failed?: number } | undefined)?.failed ?? 0;
    const cancelled = (result.data as { cancelled?: number } | undefined)?.cancelled ?? ids.length;
    if (failed > 0) toast.warning(`Cancelled ${cancelled}; ${failed} could not be cancelled.`);
    else toast.success(`Cancelled ${cancelled} booking(s).`);
    setSelected(new Set());
    router.refresh();
  }

  // Clear any selection when switching tabs so a settle-tab pick can never be
  // submitted to the cancel action (or vice versa).
  React.useEffect(() => {
    setSelected(new Set());
  }, [tab]);

  const settleMode = tab === "cod" && canSettle;
  const cancelMode = tab === "all" && canWrite;
  const showCheckboxes = settleMode || cancelMode;
  const unsettled = shipments.filter((s) => s.status === "delivered" && !s.cod_settled);
  const expectedTotal = unsettled.reduce((sum, s) => sum + (Number(s.cod_amount) || 0), 0);
  const cancellableCount = shipments.filter(isCancellable).length;

  return (
    <div className="space-y-4">
      <SlidingTabs tabs={TABS} active={tab} onSelect={goToTab} />

      <div key={tab} className="animate-fade-in space-y-4">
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
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="outline" disabled={syncing} onClick={syncNow}>
            {syncing ? <ThunderLoader className="mr-2 h-4 w-4" /> : null}
            {syncing ? "Syncing…" : "Sync now"}
          </Button>
          {canWrite && (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setFormError(null);
                setAddForm(EMPTY_ADD_FORM);
                setAddOpen(true);
              }}
            >
              Add shipment
            </Button>
          )}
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

      {settleMode && unsettled.length > 0 && (
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" disabled={selected.size === 0 || settling} onClick={markSettled}>
            {settling ? "Marking…" : `Mark ${selected.size || ""} settled`}
          </Button>
        </div>
      )}

      {cancelMode && cancellableCount > 0 && (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={selected.size === 0 || settling}
            onClick={bulkCancel}
          >
            {settling ? "Cancelling…" : `Cancel ${selected.size || ""} booking(s)`}
          </Button>
          <span className="text-xs text-muted-foreground">
            Only booked / picked Leopards & PostEx shipments can be cancelled.
          </span>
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
                const canCancel = isCancellable(shipment);
                const selectable = settleMode ? isUnsettled : cancelMode ? canCancel : false;
                return (
                  <TableRow key={shipment.id}>
                    {showCheckboxes && (
                      <TableCell>
                        {selectable && (
                          <input
                            type="checkbox"
                            checked={selected.has(shipment.id)}
                            onChange={() => toggleSelected(shipment.id)}
                            aria-label={settleMode ? "Select for settlement" : "Select to cancel"}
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
                      {shipment.status_raw && (
                        <div className="mt-1 max-w-56 text-xs text-muted-foreground break-words">
                          Courier: {shipment.status_raw}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right">{formatCurrency(shipment.cod_amount)}</TableCell>
                    <TableCell className="text-right text-muted-foreground">
                      {daysSince(shipment.created_at)}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{formatDate(shipment.created_at)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button asChild type="button" size="sm" variant="outline">
                          <Link href={`/courier/${shipment.id}`}>View</Link>
                        </Button>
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
                        {canWrite && (
                          <Button type="button" size="sm" variant="outline" onClick={() => openEdit(shipment)}>
                            Edit
                          </Button>
                        )}
                        {canDelete && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setFormError(null);
                              setDeleteTarget(shipment);
                            }}
                          >
                            Delete
                          </Button>
                        )}
                      </div>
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

      <Dialog open={addOpen} onOpenChange={(open) => !pending && setAddOpen(open)}>
        {addOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add shipment</DialogTitle>
              <DialogDescription>
                Books a live shipment with the courier&apos;s portal for an existing order, using the details below.
                The CN number is filled in automatically once the courier creates the booking.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitAdd} className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="add-order-ref">Order number or id</Label>
                  <Input
                    id="add-order-ref"
                    value={addForm.order_ref}
                    onChange={(e) => setAddForm({ ...addForm, order_ref: e.target.value })}
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="add-courier">Courier</Label>
                  <Select
                    id="add-courier"
                    value={addForm.courier}
                    onChange={(e) => setAddForm({ ...addForm, courier: e.target.value as BookableCourier })}
                  >
                    {BOOKABLE_COURIERS.map((c) => (
                      <option key={c} value={c}>
                        {COURIER_LABELS[c]}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="add-cod">COD amount</Label>
                  <Input
                    id="add-cod"
                    type="number"
                    min="0"
                    step="0.01"
                    value={addForm.cod_amount}
                    onChange={(e) => setAddForm({ ...addForm, cod_amount: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="add-weight">Weight (grams)</Label>
                  <Input
                    id="add-weight"
                    type="number"
                    min="0"
                    step="1"
                    value={addForm.weight_grams}
                    onChange={(e) => setAddForm({ ...addForm, weight_grams: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="add-customer-phone">Customer contact</Label>
                  <Input
                    id="add-customer-phone"
                    value={addForm.customer_phone}
                    onChange={(e) => setAddForm({ ...addForm, customer_phone: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="add-customer-city">Customer city</Label>
                  <Input
                    id="add-customer-city"
                    value={addForm.customer_city}
                    onChange={(e) => setAddForm({ ...addForm, customer_city: e.target.value })}
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="add-customer-address">Customer address</Label>
                  <Input
                    id="add-customer-address"
                    value={addForm.customer_address}
                    onChange={(e) => setAddForm({ ...addForm, customer_address: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="add-shipper-name">Shipper name</Label>
                  <Input
                    id="add-shipper-name"
                    value={addForm.shipper_name}
                    onChange={(e) => setAddForm({ ...addForm, shipper_name: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="add-shipper-phone">Shipper contact number</Label>
                  <Input
                    id="add-shipper-phone"
                    value={addForm.shipper_phone}
                    onChange={(e) => setAddForm({ ...addForm, shipper_phone: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="add-shipper-city">Shipper city</Label>
                  <Input
                    id="add-shipper-city"
                    value={addForm.shipper_city}
                    onChange={(e) => setAddForm({ ...addForm, shipper_city: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="add-shipper-address">Shipper house address</Label>
                  <Input
                    id="add-shipper-address"
                    value={addForm.shipper_address}
                    onChange={(e) => setAddForm({ ...addForm, shipper_address: e.target.value })}
                  />
                </div>
              </div>
              {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setAddOpen(false)} disabled={pending}>
                  Cancel
                </Button>
                <Button type="submit" disabled={pending}>
                  {pending ? <ThunderLoader className="mr-2 h-4 w-4" /> : null}
                  {pending ? "Saving…" : "Add shipment"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={editTarget !== null} onOpenChange={(open) => !pending && !open && setEditTarget(null)}>
        {editTarget && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Edit shipment</DialogTitle>
              <DialogDescription>
                {editTarget.orders?.order_number ?? editTarget.order_id.slice(0, 8)} — {editTarget.cn_number ?? "no CN yet"}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitEdit} className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="edit-courier">Courier</Label>
                  <Select
                    id="edit-courier"
                    value={editForm.courier}
                    onChange={(e) => setEditForm({ ...editForm, courier: e.target.value as Courier })}
                  >
                    {COURIERS.map((c) => (
                      <option key={c} value={c}>
                        {COURIER_LABELS[c]}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-status">Status</Label>
                  <Select
                    id="edit-status"
                    value={editForm.status}
                    onChange={(e) => setEditForm({ ...editForm, status: e.target.value as ShipmentStatus })}
                  >
                    <option value="">—</option>
                    {SHIPMENT_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {SHIPMENT_STATUS_LABELS[s]}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-cn">CN number</Label>
                  <Input
                    id="edit-cn"
                    value={editForm.cn_number}
                    onChange={(e) => setEditForm({ ...editForm, cn_number: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-cod">COD amount</Label>
                  <Input
                    id="edit-cod"
                    type="number"
                    min="0"
                    step="0.01"
                    value={editForm.cod_amount}
                    onChange={(e) => setEditForm({ ...editForm, cod_amount: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-weight">Weight (grams)</Label>
                  <Input
                    id="edit-weight"
                    type="number"
                    min="0"
                    step="1"
                    value={editForm.weight_grams}
                    onChange={(e) => setEditForm({ ...editForm, weight_grams: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-customer-phone">Customer contact</Label>
                  <Input
                    id="edit-customer-phone"
                    value={editForm.customer_phone}
                    onChange={(e) => setEditForm({ ...editForm, customer_phone: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-customer-city">Customer city</Label>
                  <Input
                    id="edit-customer-city"
                    value={editForm.customer_city}
                    onChange={(e) => setEditForm({ ...editForm, customer_city: e.target.value })}
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="edit-customer-address">Customer address</Label>
                  <Input
                    id="edit-customer-address"
                    value={editForm.customer_address}
                    onChange={(e) => setEditForm({ ...editForm, customer_address: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-shipper-name">Shipper name</Label>
                  <Input
                    id="edit-shipper-name"
                    value={editForm.shipper_name}
                    onChange={(e) => setEditForm({ ...editForm, shipper_name: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-shipper-phone">Shipper contact number</Label>
                  <Input
                    id="edit-shipper-phone"
                    value={editForm.shipper_phone}
                    onChange={(e) => setEditForm({ ...editForm, shipper_phone: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-shipper-city">Shipper city</Label>
                  <Input
                    id="edit-shipper-city"
                    value={editForm.shipper_city}
                    onChange={(e) => setEditForm({ ...editForm, shipper_city: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-shipper-address">Shipper house address</Label>
                  <Input
                    id="edit-shipper-address"
                    value={editForm.shipper_address}
                    onChange={(e) => setEditForm({ ...editForm, shipper_address: e.target.value })}
                  />
                </div>
              </div>
              {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEditTarget(null)} disabled={pending}>
                  Cancel
                </Button>
                <Button type="submit" disabled={pending}>
                  {pending ? <ThunderLoader className="mr-2 h-4 w-4" /> : null}
                  {pending ? "Saving…" : "Save changes"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !pending && !open && setDeleteTarget(null)}>
        {deleteTarget && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete shipment</DialogTitle>
              <DialogDescription>
                Permanently remove this shipment record
                {deleteTarget.cn_number ? ` (CN ${deleteTarget.cn_number})` : ""}? This cannot be undone.
              </DialogDescription>
            </DialogHeader>
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)} disabled={pending}>
                Cancel
              </Button>
              <Button type="button" variant="destructive" disabled={pending} onClick={confirmDelete}>
                {pending ? "Deleting…" : "Delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
        </>
      )}
      </div>
    </div>
  );
}
