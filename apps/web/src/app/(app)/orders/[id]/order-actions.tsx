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
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

async function postJson(
  url: string,
  body?: unknown,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(url, {
      method: "POST",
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

export function OrderActions({ orderId, status }: { orderId: string; status: OrderStatus }) {
  const router = useRouter();
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [cancelOpen, setCancelOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [cancelError, setCancelError] = React.useState<string | null>(null);

  const canConfirm = canTransitionOrderStatus(status, "confirmed");
  const canCancel = canTransitionOrderStatus(status, "cancelled");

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

  if (!canConfirm && !canCancel) {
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
        {canConfirm && (
          <Button size="sm" disabled={pending} onClick={confirm}>
            Confirm order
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
      </div>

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
    </div>
  );
}
