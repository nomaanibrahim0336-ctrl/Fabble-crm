"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { canTransitionOrderStatus, type OrderStatus } from "@fabble/shared";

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
import { Textarea } from "@/components/ui/textarea";
import { matchLeopardsCityId, matchPostExCityName, useLeopardsCities, usePostExOperationalCities, usePostExOrderTypes } from "@/components/couriers/use-leopards-cities";

/**
 * PostEx's Order Types API (`get-order-types`) lists its account-level types
 * as "Normal"/"Reversed"/"Replacement", but the Order Creation API's own
 * `orderType` field documents the value it actually accepts as
 * "Normal"/"Reverse"/"Replacement" (singular) — the two sections of PostEx's
 * guide disagree on the exact spelling. This maps the displayed value to the
 * one actually submitted when booking.
 */
const POSTEX_ORDER_TYPE_VALUE: Record<string, "Normal" | "Reverse" | "Replacement"> = {
  Normal: "Normal",
  Reversed: "Reverse",
  Reverse: "Reverse",
  Replacement: "Replacement",
};

async function postJson(
  url: string,
  body?: unknown,
  method: "POST" | "DELETE" = "POST",
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.ok) return { ok: true };
    const payload = (await response.json().catch(() => null)) as
      | { error?: { message?: string } }
      | null;
    return { ok: false, error: payload?.error?.message ?? `Request failed (${response.status}).` };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}

/** Statuses where the shipping address/notes/items can still be edited (must match the API route). */
const EDITABLE_STATUSES = new Set<OrderStatus>(["new", "confirming", "confirmed", "packed"]);

export function OrderActions({
  orderId,
  status,
  shippingCity,
  canDelete = false,
  canRefund = false,
  orderSubtotal = 0,
  orderDiscount = 0,
  currentRefund = 0,
}: {
  orderId: string;
  status: OrderStatus;
  shippingCity: string | null;
  canDelete?: boolean;
  canRefund?: boolean;
  orderSubtotal?: number | null;
  orderDiscount?: number | null;
  currentRefund?: number | null;
}) {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [cancelError, setCancelError] = React.useState<string | null>(null);
  const [refundOpen, setRefundOpen] = React.useState(false);
  const [refundAmount, setRefundAmount] = React.useState("");
  const [refundReason, setRefundReason] = React.useState("");
  const [refundError, setRefundError] = React.useState<string | null>(null);

  const netValue = Number(orderSubtotal ?? 0) - Number(orderDiscount ?? 0);
  const currentRefundValue = Number(currentRefund ?? 0);
  const canRecordRefund = canRefund && status === "delivered";
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  const [bookOpen, setBookOpen] = React.useState(false);
  const [weight, setWeight] = React.useState("");
  const [pieces, setPieces] = React.useState("1");
  const [courier, setCourier] = React.useState<"leopards" | "postex" | "tcs" | "trax">("postex");
  const [bookError, setBookError] = React.useState<string | null>(null);
  const [destinationCityId, setDestinationCityId] = React.useState("");
  const [postexOrderType, setPostexOrderType] = React.useState("Normal");
  const [postexCityName, setPostexCityName] = React.useState("");
  const { cities: leopardsCities, error: citiesError } = useLeopardsCities(bookOpen && courier === "leopards");
  const { types: postexOrderTypes } = usePostExOrderTypes(bookOpen && courier === "postex");
  const { cities: postexCities, error: postexCitiesError } = usePostExOperationalCities(bookOpen && courier === "postex");

  React.useEffect(() => {
    if (postexCities && !postexCityName) {
      setPostexCityName(matchPostExCityName(postexCities, shippingCity));
    }
  }, [postexCities, shippingCity, postexCityName]);

  React.useEffect(() => {
    if (leopardsCities && !destinationCityId) {
      setDestinationCityId(matchLeopardsCityId(leopardsCities, shippingCity));
    }
  }, [leopardsCities, shippingCity, destinationCityId]);

  const canConfirm = canTransitionOrderStatus(status, "confirmed");
  const canCancel = canTransitionOrderStatus(status, "cancelled");
  const canBookCourier = canTransitionOrderStatus(status, "booked");
  const canEdit = EDITABLE_STATUSES.has(status);

  async function confirm() {
    setError(null);
    setPending(true);
    const result = await postJson(`/api/orders/${orderId}/confirm`);
    setPending(false);
    if (!result.ok) {
      setError(result.error ?? "Something went wrong.");
      return;
    }
    toast.success("Order confirmed.");
    router.refresh();
  }

  async function submitCancel(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!reason.trim()) {
      setCancelError("A reason is required.");
      return;
    }
    setCancelError(null);
    setPending(true);
    const result = await postJson(`/api/orders/${orderId}/cancel`, { reason: reason.trim() });
    setPending(false);
    if (!result.ok) {
      setCancelError(result.error ?? "Something went wrong.");
      return;
    }
    setCancelOpen(false);
    setReason("");
    toast.success("Order cancelled.");
    router.refresh();
  }

  async function submitRefund(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amount = Number(refundAmount);
    if (refundAmount.trim() === "" || !Number.isFinite(amount) || amount < 0) {
      setRefundError("Enter a non-negative refund amount.");
      return;
    }
    if (amount > netValue) {
      setRefundError(`Refund cannot exceed the order's net value (${netValue.toFixed(2)}).`);
      return;
    }
    setRefundError(null);
    setPending(true);
    const result = await postJson(`/api/orders/${orderId}/refund`, {
      refund_amount: amount,
      reason: refundReason.trim() || undefined,
    });
    setPending(false);
    if (!result.ok) {
      setRefundError(result.error ?? "Something went wrong.");
      return;
    }
    setRefundOpen(false);
    toast.success("Refund recorded.");
    router.refresh();
  }

  async function submitBookCourier(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const weightValue = Number(weight);
    const piecesValue = Number(pieces);
    if (!Number.isFinite(weightValue) || weightValue <= 0) {
      setBookError("Enter the package weight in grams.");
      return;
    }
    if (!Number.isInteger(piecesValue) || piecesValue <= 0) {
      setBookError("Pieces must be a positive whole number.");
      return;
    }
    setBookError(null);
    setPending(true);
    const result = await postJson(`/api/orders/${orderId}/book-courier`, {
      weight_grams: weightValue,
      pieces: piecesValue,
      courier,
      destination_city_id: courier === "leopards" && destinationCityId ? destinationCityId : undefined,
      postex_city_name: courier === "postex" && postexCityName ? postexCityName : undefined,
      postex_order_type: courier === "postex" ? (POSTEX_ORDER_TYPE_VALUE[postexOrderType] ?? "Normal") : undefined,
    });
    setPending(false);
    if (!result.ok) {
      setBookError(result.error ?? "Something went wrong.");
      return;
    }
    setBookOpen(false);
    setWeight("");
    setPieces("1");
    toast.success("Courier booked.");
    router.refresh();
  }

  async function deleteOrder() {
    setDeleteError(null);
    setPending(true);
    const result = await postJson(`/api/orders/${orderId}`, undefined, "DELETE");
    setPending(false);
    if (!result.ok) {
      setDeleteError(result.error ?? "Something went wrong.");
      return;
    }
    setDeleteOpen(false);
    toast.success("Order deleted.");
    router.push("/orders");
  }

  if (!canConfirm && !canCancel && !canBookCourier && !canEdit && !canDelete && !canRecordRefund) {
    return <p className="text-sm text-muted-foreground">No actions available for this status.</p>;
  }

  return (
    <div className="space-y-3">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {canEdit && (
          <Button
            data-testid="order-edit-button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => router.push(`/orders/${orderId}/edit`)}
          >
            Edit order
          </Button>
        )}
        {canConfirm && (
          <Button data-testid="order-confirm-button" size="sm" disabled={pending} onClick={confirm}>
            Confirm order
          </Button>
        )}
        {canBookCourier && (
          <Button
            data-testid="order-book-courier-button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setBookError(null);
              setWeight("");
              setPieces("1");
              setDestinationCityId("");
              setBookOpen(true);
            }}
          >
            Book courier
          </Button>
        )}
        {canCancel && (
          <Button
            data-testid="order-cancel-button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setCancelError(null);
              setReason("");
              setCancelOpen(true);
            }}
          >
            Cancel order
          </Button>
        )}
        {canRecordRefund && (
          <Button
            data-testid="order-refund-button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setRefundError(null);
              setRefundAmount(currentRefundValue > 0 ? String(currentRefundValue) : "");
              setRefundReason("");
              setRefundOpen(true);
            }}
          >
            Record refund
          </Button>
        )}
        {canDelete && (
          <Button
            data-testid="order-delete-button"
            size="sm"
            variant="destructive"
            disabled={pending}
            onClick={() => {
              setDeleteError(null);
              setDeleteOpen(true);
            }}
          >
            Delete order
          </Button>
        )}
      </div>

      <Dialog open={deleteOpen} onOpenChange={(open) => !pending && setDeleteOpen(open)}>
        {deleteOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete order</DialogTitle>
              <DialogDescription>
                This soft-deletes the order — it's hidden from the list and releases any committed inventory, but
                stays in the database for records.
              </DialogDescription>
            </DialogHeader>
            {deleteError && (
              <p role="alert" className="text-sm text-destructive">
                {deleteError}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDeleteOpen(false)} disabled={pending}>
                Close
              </Button>
              <Button data-testid="order-delete-confirm-button" type="button" variant="destructive" disabled={pending} onClick={deleteOrder}>
                {pending ? "Deleting…" : "Delete order"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={cancelOpen} onOpenChange={(open) => !pending && setCancelOpen(open)}>
        {cancelOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Cancel order</DialogTitle>
              <DialogDescription>
                This will mark the order as cancelled and release any committed inventory.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitCancel} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="cancel-reason">Reason</Label>
                <Textarea
                  id="cancel-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Customer requested cancellation"
                  required
                />
              </div>
              {cancelError && (
                <p role="alert" className="text-sm text-destructive">
                  {cancelError}
                </p>
              )}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setCancelOpen(false)}
                  disabled={pending}
                >
                  Close
                </Button>
                <Button data-testid="order-cancel-confirm-button" type="submit" variant="destructive" disabled={pending}>
                  {pending ? "Cancelling…" : "Cancel order"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={refundOpen} onOpenChange={(open) => !pending && setRefundOpen(open)}>
        {refundOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Record refund</DialogTitle>
              <DialogDescription>
                Partial or full money-back on a delivered order where the customer keeps the goods. This reduces the
                order&apos;s revenue in the P&amp;L; inventory and COGS are unaffected and the order stays delivered.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitRefund} className="space-y-4">
              <div className="rounded-md border bg-muted/40 p-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Order net value</span>
                  <span className="font-medium tabular-nums">{netValue.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Currently refunded</span>
                  <span className="font-medium tabular-nums">{currentRefundValue.toFixed(2)}</span>
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="refund-amount">Total refunded (PKR)</Label>
                <Input
                  id="refund-amount"
                  type="number"
                  min="0"
                  max={netValue}
                  step="0.01"
                  value={refundAmount}
                  onChange={(e) => setRefundAmount(e.target.value)}
                  placeholder="e.g. 500.00"
                  required
                />
                <p className="text-xs text-muted-foreground">
                  This is the cumulative total refunded on the order — set it to the new total, not the additional
                  amount. Capped at the net value ({netValue.toFixed(2)}).
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="refund-reason">Reason (optional)</Label>
                <Textarea
                  id="refund-reason"
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  placeholder="e.g. Damaged item, goodwill adjustment"
                />
              </div>
              {refundError && (
                <p role="alert" className="text-sm text-destructive">
                  {refundError}
                </p>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setRefundOpen(false)} disabled={pending}>
                  Close
                </Button>
                <Button data-testid="order-refund-confirm-button" type="submit" disabled={pending}>
                  {pending ? "Saving…" : "Save refund"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>

      <Dialog open={bookOpen} onOpenChange={(open) => !pending && setBookOpen(open)}>
        {bookOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Book courier</DialogTitle>
              <DialogDescription>
                Books a shipment using the order's shipping address and total as the COD amount.
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitBookCourier} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="book-courier">Courier</Label>
                <Select
                  id="book-courier"
                  value={courier}
                  onChange={(e) => {
                    setCourier(e.target.value as "leopards" | "postex" | "tcs" | "trax");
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
              {courier === "leopards" && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  If Leopards returns &ldquo;account is dormant,&rdquo; they have blocked bookings on
                  that merchant account — switch to PostEx or ask Leopards to reactivate.
                </p>
              )}
              {courier === "leopards" && (
                <div className="space-y-2">
                  <Label htmlFor="book-city">Destination city</Label>
                  <Select
                    id="book-city"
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
                    Order's saved city: {shippingCity ?? "—"}. Pre-selected from Leopards' city list when it matches.
                  </p>
                </div>
              )}
              {courier === "postex" && (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="book-postex-city">Destination city</Label>
                    <Select
                      id="book-postex-city"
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
                    <p className="text-xs text-muted-foreground">
                      Order's saved city: {shippingCity ?? "—"}. Pre-selected from PostEx's delivery city list when it
                      matches.
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="book-postex-order-type">Order type</Label>
                    <Select
                      id="book-postex-order-type"
                      value={postexOrderType}
                      onChange={(e) => setPostexOrderType(e.target.value)}
                    >
                      {(postexOrderTypes ?? ["Normal", "Reversed", "Replacement"]).map((type) => (
                        <option key={type} value={type}>
                          {type}
                        </option>
                      ))}
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      "Normal" is a standard forward delivery — leave this unless PostEx should treat the shipment as a
                      return pickup or replacement. This app's own order status flow always tracks the order as a
                      normal delivery regardless of what's picked here.
                    </p>
                  </div>
                </>
              )}
              <div className="space-y-2">
                <Label htmlFor="book-weight">Package weight (grams)</Label>
                <Input
                  id="book-weight"
                  type="number"
                  min="1"
                  value={weight}
                  onChange={(e) => setWeight(e.target.value)}
                  placeholder="e.g. 500"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="book-pieces">Pieces</Label>
                <Input
                  id="book-pieces"
                  type="number"
                  min="1"
                  step="1"
                  value={pieces}
                  onChange={(e) => setPieces(e.target.value)}
                  required
                />
              </div>
              {bookError && (
                <p role="alert" className="text-sm text-destructive">
                  {bookError}
                </p>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setBookOpen(false)} disabled={pending}>
                  Close
                </Button>
                <Button data-testid="order-book-courier-confirm-button" type="submit" disabled={pending}>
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
