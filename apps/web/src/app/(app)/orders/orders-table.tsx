"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import {
  ORDER_CHANNEL_LABELS,
  ORDER_CHANNELS,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  type OrderChannel,
  type OrderStatus,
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { matchLeopardsCityId, matchPostExCityName, useLeopardsCities, usePostExOperationalCities, usePostExOrderTypes } from "@/components/couriers/use-leopards-cities";
import { formatCurrency, formatDate, formatPhone } from "@/lib/format";
import { postJson } from "@/lib/http";

export interface OrderRow {
  id: string;
  order_number: string | null;
  status: OrderStatus;
  channel: OrderChannel | null;
  payment_method: string | null;
  payment_status: string;
  total: number | null;
  shipping_name: string | null;
  shipping_phone: string | null;
  shipping_city: string | null;
  created_at: string;
}

export const STATUS_BADGE_CLASS: Record<OrderStatus, string> = {
  new: "border-transparent bg-primary/10 text-primary",
  confirming: "border-transparent bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
  confirmed: "border-transparent bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
  packed: "border-transparent bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300",
  booked: "border-transparent bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300",
  in_transit: "border-transparent bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300",
  out_for_delivery: "border-transparent bg-cyan-100 text-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300",
  delivered: "border-transparent bg-green-100 text-green-800 dark:bg-green-950/60 dark:text-green-300",
  failed_attempt: "border-transparent bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300",
  returning: "border-transparent bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300",
  returned: "border-transparent bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300",
  cancelled: "border-transparent bg-muted text-muted-foreground",
  refunded: "border-transparent bg-muted text-muted-foreground",
};

interface BulkResult {
  order_id: string;
  ok: boolean;
  error?: string;
}

const POSTEX_ORDER_TYPE_VALUE: Record<string, "Normal" | "Reverse" | "Replacement"> = {
  Normal: "Normal",
  Reversed: "Reverse",
  Reverse: "Reverse",
  Replacement: "Replacement",
};

export function OrdersTable({
  orders,
  total,
  page,
  pageSize,
  filters,
  canManage,
  canDelete = false,
}: {
  orders: OrderRow[];
  total: number;
  page: number;
  pageSize: number;
  filters: { status?: OrderStatus; channel?: OrderChannel; q: string };
  canManage: boolean;
  /** Bulk delete is gated separately (owner-only orders.delete), same as the single-order delete on the detail page. */
  canDelete?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [search, setSearch] = React.useState(filters.q);
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [pending, setPending] = React.useState(false);
  const [bulkError, setBulkError] = React.useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [cancelReason, setCancelReason] = React.useState("");
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [bookOpen, setBookOpen] = React.useState(false);
  const [weight, setWeight] = React.useState("");
  const [pieces, setPieces] = React.useState("1");
  const [bulkCourier, setBulkCourier] = React.useState<"leopards" | "postex" | "tcs" | "trax">("postex");
  const [destinationCityId, setDestinationCityId] = React.useState("");
  const [postexCityName, setPostexCityName] = React.useState("");
  const [postexOrderType, setPostexOrderType] = React.useState("Normal");

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const selectedIds = React.useMemo(() => Array.from(selected), [selected]);
  const singleSelectedOrder = selectedIds.length === 1 ? orders.find((o) => o.id === selectedIds[0]) ?? null : null;
  const { cities: leopardsCities, error: citiesError } = useLeopardsCities(
    bookOpen && bulkCourier === "leopards" && singleSelectedOrder !== null,
  );
  const { cities: postexCities, error: postexCitiesError } = usePostExOperationalCities(
    bookOpen && bulkCourier === "postex" && singleSelectedOrder !== null,
  );
  const { types: postexOrderTypes } = usePostExOrderTypes(bookOpen && bulkCourier === "postex");

  React.useEffect(() => {
    if (postexCities && singleSelectedOrder && !postexCityName) {
      setPostexCityName(matchPostExCityName(postexCities, singleSelectedOrder.shipping_city));
    }
  }, [postexCities, singleSelectedOrder, postexCityName]);

  React.useEffect(() => {
    if (leopardsCities && singleSelectedOrder && !destinationCityId) {
      setDestinationCityId(matchLeopardsCityId(leopardsCities, singleSelectedOrder.shipping_city));
    }
  }, [leopardsCities, singleSelectedOrder, destinationCityId]);

  React.useEffect(() => {
    setSelected(new Set());
  }, [orders]);

  function updateParams(updates: Record<string, string | undefined>) {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  function onSearchSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    updateParams({ q: search.trim() || undefined });
  }

  function goToPage(nextPage: number) {
    const params = new URLSearchParams(searchParams.toString());
    if (nextPage > 1) params.set("page", String(nextPage));
    else params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  function toggleAll() {
    setSelected((prev) => (prev.size === orders.length ? new Set() : new Set(orders.map((o) => o.id))));
  }

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function summarizeFailures(results: BulkResult[]): string | null {
    const failed = results.filter((r) => !r.ok);
    if (failed.length === 0) return null;
    return `${failed.length} of ${results.length} order(s) failed: ${failed[0]!.error ?? "unknown error"}${
      failed.length > 1 ? ` (+${failed.length - 1} more)` : ""
    }`;
  }

  async function bulkStatus(status: OrderStatus, reason?: string) {
    setBulkError(null);
    setPending(true);
    const result = await postJson("/api/orders/bulk/status", "POST", { order_ids: selectedIds, status, reason });
    setPending(false);
    if (!result.ok) {
      setBulkError(result.error ?? "Something went wrong.");
      return;
    }
    const failure = summarizeFailures((result.data as { results: BulkResult[] }).results);
    if (failure) {
      setBulkError(failure);
    } else {
      toast.success(
        status === "cancelled"
          ? "Orders cancelled."
          : status === "packed"
            ? "Orders marked as packed."
            : "Orders confirmed.",
      );
    }
    setSelected(new Set());
    router.refresh();
  }

  async function submitDelete() {
    setBulkError(null);
    setPending(true);
    const result = await postJson("/api/orders/bulk/delete", "POST", { order_ids: selectedIds });
    setPending(false);
    setDeleteOpen(false);
    if (!result.ok) {
      setBulkError(result.error ?? "Something went wrong.");
      return;
    }
    const failure = summarizeFailures((result.data as { results: BulkResult[] }).results);
    if (failure) {
      setBulkError(failure);
    } else {
      toast.success(`${selectedIds.length} order(s) deleted.`);
    }
    setSelected(new Set());
    router.refresh();
  }

  async function submitCancel(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!cancelReason.trim()) {
      setBulkError("A reason is required.");
      return;
    }
    setCancelOpen(false);
    const reason = cancelReason.trim();
    setCancelReason("");
    await bulkStatus("cancelled", reason);
  }

  async function submitBookCourier(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const weightValue = Number(weight);
    const piecesValue = Number(pieces);
    if (!Number.isFinite(weightValue) || weightValue <= 0) {
      setBulkError("Enter the package weight in grams.");
      return;
    }
    if (!Number.isInteger(piecesValue) || piecesValue <= 0) {
      setBulkError("Pieces must be a positive whole number.");
      return;
    }
    setBulkError(null);
    setPending(true);
    const result = await postJson("/api/orders/bulk/book", "POST", {
      order_ids: selectedIds,
      weight_grams: weightValue,
      pieces: piecesValue,
      courier: bulkCourier,
      destination_city_id:
        bulkCourier === "leopards" && singleSelectedOrder && destinationCityId ? destinationCityId : undefined,
      postex_city_name:
        bulkCourier === "postex" && singleSelectedOrder && postexCityName ? postexCityName : undefined,
      postex_order_type:
        bulkCourier === "postex" ? (POSTEX_ORDER_TYPE_VALUE[postexOrderType] ?? "Normal") : undefined,
    });
    setPending(false);
    if (!result.ok) {
      setBulkError(result.error ?? "Something went wrong.");
      return;
    }
    const failure = summarizeFailures((result.data as { results: BulkResult[] }).results);
    if (failure) {
      setBulkError(failure);
    } else {
      toast.success("Courier booked.");
    }
    setBookOpen(false);
    setWeight("");
    setPieces("1");
    setDestinationCityId("");
    setPostexCityName("");
    setSelected(new Set());
    router.refresh();
  }

  async function printLabels() {
    setBulkError(null);
    setPending(true);
    try {
      const response = await fetch("/api/orders/bulk/labels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ order_ids: selectedIds }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        setBulkError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "courier-labels.pdf";
      link.click();
      URL.revokeObjectURL(url);
      toast.success("Airway bills downloaded.");
    } catch {
      setBulkError("Network error — please try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <form onSubmit={onSearchSubmit} className="flex items-end gap-2">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground" htmlFor="orders-search">
              Search
            </label>
            <Input
              id="orders-search"
              placeholder="Order #, name or phone"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-56"
            />
          </div>
          <Button type="submit" variant="outline" size="sm">
            Search
          </Button>
        </form>

        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="orders-status">
            Status
          </label>
          <Select
            id="orders-status"
            value={filters.status ?? ""}
            onChange={(e) => updateParams({ status: e.target.value || undefined })}
            className="w-48"
          >
            <option value="">All statuses</option>
            {ORDER_STATUSES.map((status) => (
              <option key={status} value={status}>
                {ORDER_STATUS_LABELS[status]}
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor="orders-channel">
            Channel
          </label>
          <Select
            id="orders-channel"
            value={filters.channel ?? ""}
            onChange={(e) => updateParams({ channel: e.target.value || undefined })}
            className="w-48"
          >
            <option value="">All channels</option>
            {ORDER_CHANNELS.map((channel) => (
              <option key={channel} value={channel}>
                {ORDER_CHANNEL_LABELS[channel]}
              </option>
            ))}
          </Select>
        </div>

        {(filters.status || filters.channel || filters.q) && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearch("");
              router.push(pathname);
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      {canManage && selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-3">
          <span className="text-sm font-medium">{selectedIds.length} selected</span>
          <Button type="button" size="sm" disabled={pending} onClick={() => bulkStatus("confirmed")}>
            Confirm
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => bulkStatus("packed")}>
            Mark packed
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setBulkError(null);
              setWeight("");
              setPieces("1");
              setDestinationCityId("");
              setBookOpen(true);
            }}
          >
            Book courier
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={printLabels}>
            Print airway bills
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setBulkError(null);
              setCancelReason("");
              setCancelOpen(true);
            }}
          >
            Cancel
          </Button>
          {canDelete && (
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={pending}
              onClick={() => {
                setBulkError(null);
                setDeleteOpen(true);
              }}
            >
              Delete
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setSelected(new Set())}>
            Clear selection
          </Button>
        </div>
      )}

      {bulkError && (
        <p role="alert" className="text-sm text-destructive">
          {bulkError}
        </p>
      )}

      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              {canManage && (
                <TableHead className="w-10">
                  <input
                    type="checkbox"
                    aria-label="Select all orders on this page"
                    checked={orders.length > 0 && selected.size === orders.length}
                    onChange={toggleAll}
                  />
                </TableHead>
              )}
              <TableHead>Order</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>City</TableHead>
              <TableHead>Channel</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Payment</TableHead>
              <TableHead className="text-right">Total</TableHead>
              <TableHead>Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {orders.length === 0 ? (
              <TableRow>
                <TableCell colSpan={canManage ? 9 : 8} className="text-center text-sm text-muted-foreground">
                  No orders found.
                </TableCell>
              </TableRow>
            ) : (
              orders.map((order) => (
                <TableRow
                  key={order.id}
                  className="cursor-pointer"
                  onClick={() => router.push(`/orders/${order.id}`)}
                >
                  {canManage && (
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        aria-label={`Select order ${order.order_number ?? order.id}`}
                        checked={selected.has(order.id)}
                        onChange={() => toggleOne(order.id)}
                      />
                    </TableCell>
                  )}
                  <TableCell className="font-medium">
                    <Link
                      href={`/orders/${order.id}`}
                      className="hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {order.order_number ?? order.id.slice(0, 8)}
                    </Link>
                  </TableCell>
                  <TableCell>
                    <div>{order.shipping_name ?? "—"}</div>
                    <div className="text-xs text-muted-foreground">
                      {formatPhone(order.shipping_phone)}
                    </div>
                  </TableCell>
                  <TableCell>{order.shipping_city ?? "—"}</TableCell>
                  <TableCell>
                    {order.channel ? ORDER_CHANNEL_LABELS[order.channel] : "—"}
                  </TableCell>
                  <TableCell>
                    <Badge className={STATUS_BADGE_CLASS[order.status]}>
                      {ORDER_STATUS_LABELS[order.status]}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {order.payment_status}
                  </TableCell>
                  <TableCell className="text-right">{formatCurrency(order.total)}</TableCell>
                  <TableCell className="text-sm text-muted-foreground">
                    {formatDate(order.created_at, "datetime")}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {total === 0
            ? "0 orders"
            : `Showing ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`}
        </span>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => goToPage(page - 1)}
          >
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

      <Dialog open={cancelOpen} onOpenChange={(open) => !pending && setCancelOpen(open)}>
        {cancelOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Cancel {selectedIds.length} order(s)</DialogTitle>
              <DialogDescription>
                Legal transitions only — orders that can't be cancelled from their current status will be skipped.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitCancel} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="bulk-cancel-reason">Reason</Label>
                <Textarea
                  id="bulk-cancel-reason"
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="e.g. Out of stock"
                  required
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setCancelOpen(false)} disabled={pending}>
                  Close
                </Button>
                <Button type="submit" variant="destructive" disabled={pending}>
                  {pending ? "Cancelling…" : "Cancel orders"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={deleteOpen} onOpenChange={(open) => !pending && setDeleteOpen(open)}>
        {deleteOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete {selectedIds.length} order(s)</DialogTitle>
              <DialogDescription>
                Orders are hidden from this list but kept in the database for records — stock committed by any
                undelivered order in the selection is released first. This can&apos;t be undone from here.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDeleteOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="button" variant="destructive" disabled={pending} onClick={submitDelete}>
                {pending ? "Deleting…" : "Delete orders"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={bookOpen} onOpenChange={(open) => !pending && setBookOpen(open)}>
        {bookOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Book courier for {selectedIds.length} order(s)</DialogTitle>
              <DialogDescription>
                Books a shipment for each packed order using its shipping address and total as the COD amount. The
                same courier/weight/pieces are applied to every shipment.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitBookCourier} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="bulk-book-courier">Courier</Label>
                <Select
                  id="bulk-book-courier"
                  value={bulkCourier}
                  onChange={(e) => {
                    setBulkCourier(e.target.value as "leopards" | "postex" | "tcs" | "trax");
                    setDestinationCityId("");
                    setPostexCityName("");
                  }}
                >
                  <option value="leopards">Leopards</option>
                  <option value="postex">PostEx</option>
                  <option value="tcs">TCS</option>
                  <option value="trax">Trax</option>
                </Select>
              </div>
              {bulkCourier === "leopards" && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  If Leopards returns &ldquo;account is dormant,&rdquo; they have blocked bookings on
                  that merchant account — switch to PostEx or ask Leopards to reactivate.
                </p>
              )}
              {bulkCourier === "leopards" && singleSelectedOrder && (
                <div className="space-y-2">
                  <Label htmlFor="bulk-book-city">Destination city</Label>
                  <Select
                    id="bulk-book-city"
                    value={destinationCityId}
                    onChange={(e) => setDestinationCityId(e.target.value)}
                    disabled={!leopardsCities}
                    required
                  >
                    <option value="">{leopardsCities ? "Select a city…" : "Loading cities…"}</option>
                    {leopardsCities?.map((city) => (
                      <option key={city.id} value={city.id}>
                        {city.name}
                      </option>
                    ))}
                  </Select>
                  {citiesError && <p className="text-sm text-destructive">{citiesError}</p>}
                  <p className="text-xs text-muted-foreground">
                    Order's saved city: {singleSelectedOrder.shipping_city ?? "—"}. Pre-selected from Leopards' city
                    list when it matches.
                  </p>
                </div>
              )}
              {bulkCourier === "leopards" && !singleSelectedOrder && (
                <p className="text-xs text-muted-foreground">
                  Select a single order to pick its destination city from Leopards' city list. With multiple orders
                  selected, each order's saved shipping city is matched automatically.
                </p>
              )}
              {bulkCourier === "postex" && singleSelectedOrder && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="bulk-book-postex-city">Destination city</Label>
                    <Select
                      id="bulk-book-postex-city"
                      value={postexCityName}
                      onChange={(e) => setPostexCityName(e.target.value)}
                      disabled={!postexCities}
                      required
                    >
                      <option value="">{postexCities ? "Select a city…" : "Loading cities…"}</option>
                      {postexCities?.map((city) => (
                        <option key={city.name} value={city.name}>
                          {city.name}
                        </option>
                      ))}
                    </Select>
                    {postexCitiesError && <p className="text-sm text-destructive">{postexCitiesError}</p>}
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="bulk-book-postex-order-type">Order type</Label>
                    <Select
                      id="bulk-book-postex-order-type"
                      value={postexOrderType}
                      onChange={(e) => setPostexOrderType(e.target.value)}
                    >
                      {(postexOrderTypes ?? ["Normal", "Reversed", "Replacement"]).map((type) => (
                        <option key={type} value={type}>
                          {type}
                        </option>
                      ))}
                    </Select>
                  </div>
                </>
              )}
              {bulkCourier === "postex" && !singleSelectedOrder && (
                <p className="text-xs text-muted-foreground">
                  With multiple orders selected, each order's shipping city is matched to PostEx automatically. Select
                  one order to override the destination city or order type.
                </p>
              )}
              <div className="space-y-2">
                <Label htmlFor="bulk-book-weight">Package weight (grams)</Label>
                <Input
                  id="bulk-book-weight"
                  type="number"
                  min="1"
                  value={weight}
                  onChange={(e) => setWeight(e.target.value)}
                  placeholder="e.g. 500"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="bulk-book-pieces">Pieces</Label>
                <Input
                  id="bulk-book-pieces"
                  type="number"
                  min="1"
                  step="1"
                  value={pieces}
                  onChange={(e) => setPieces(e.target.value)}
                  required
                />
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setBookOpen(false)} disabled={pending}>
                  Close
                </Button>
                <Button type="submit" disabled={pending}>
                  {pending ? "Booking…" : "Book courier"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
