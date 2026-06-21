"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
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
import { matchLeopardsCityId, useLeopardsCities } from "@/components/couriers/use-leopards-cities";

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
}: {
  orderId: string;
  status: OrderStatus;
  shippingCity: string | null;
  canDelete?: boolean;
}) {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [cancelError, setCancelError] = React.useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  const [bookOpen, setBookOpen] = React.useState(false);
  const [weight, setWeight] = React.useState("");
  const [pieces, setPieces] = React.useState("1");
  const [courier, setCourier] = React.useState<"leopards" | "postex" | "tcs" | "trax">("leopards");
  const [bookError, setBookError] = React.useState<string | null>(null);
  const [destinationCityId, setDestinationCityId] = React.useState("");
  const { cities: leopardsCities, error: citiesError } = useLeopardsCities(bookOpen && courier === "leopards");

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
    });
    setPending(false);
    if (!result.ok) {
      setBookError(result.error ?? "Something went wrong.");
      return;
    }
    setBookOpen(false);
    setWeight("");
    setPieces("1");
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
    router.push("/orders");
  }

  if (!canConfirm && !canCancel && !canBookCourier && !canEdit && !canDelete) {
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
          <Button size="sm" variant="outline" disabled={pending} onClick={() => router.push(`/orders/${orderId}/edit`)}>
            Edit order
          </Button>
        )}
        {canConfirm && (
          <Button size="sm" disabled={pending} onClick={confirm}>
            Confirm order
          </Button>
        )}
        {canBookCourier && (
          <Button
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
        {canDelete && (
          <Button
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
              <Button type="button" variant="destructive" disabled={pending} onClick={deleteOrder}>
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
                <Button type="submit" variant="destructive" disabled={pending}>
                  {pending ? "Cancelling…" : "Cancel order"}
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
                  }}
                >
                  <option value="leopards">Leopards</option>
                  <option value="postex">PostEx</option>
                  <option value="tcs">TCS</option>
                  <option value="trax">Trax</option>
                </Select>
              </div>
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
