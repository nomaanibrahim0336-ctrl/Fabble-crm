"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  COURIER_LABELS,
  COURIERS,
  SHIPMENT_STATUS_LABELS,
  SHIPMENT_STATUSES,
  type Courier,
  type ShipmentStatus,
} from "@fabble/shared";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { ThunderLoader } from "@/components/ui/thunder-loader";

async function postJson(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.ok) return { ok: true };
    const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    return { ok: false, error: payload?.error?.message ?? `Request failed (${response.status}).` };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}

interface PanelEntry {
  loading: boolean;
  error: string | null;
  rows: { label: string; value: string }[] | null;
}

export function ShipmentDetailActions({
  shipmentId,
  courier,
  cnNumber,
  status,
  codAmount,
  weightGrams,
  pieces,
  customerAddress,
  customerPhone,
  customerCity,
  shipperName,
  shipperPhone,
  shipperAddress,
  shipperCity,
  canRefresh,
  canWrite,
  canDelete,
}: {
  shipmentId: string;
  courier: Courier;
  cnNumber: string | null;
  status: ShipmentStatus | null;
  codAmount: number | string | null;
  weightGrams: number | null;
  pieces: number;
  customerAddress: string | null;
  customerPhone: string | null;
  customerCity: string | null;
  shipperName: string | null;
  shipperPhone: string | null;
  shipperAddress: string | null;
  shipperCity: string | null;
  canRefresh: boolean;
  canWrite: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const [openPanel, setOpenPanel] = React.useState<"pod" | "activity" | "advice-history" | "verify" | "payment" | null>(
    null,
  );
  const [panels, setPanels] = React.useState<Record<string, PanelEntry>>({});

  const [editOpen, setEditOpen] = React.useState(false);
  const [editForm, setEditForm] = React.useState({
    courier,
    cn_number: cnNumber ?? "",
    status: status ?? "",
    cod_amount: codAmount === null ? "" : String(codAmount),
    weight_grams: weightGrams === null ? "" : String(weightGrams),
    pieces: String(pieces),
    customer_address: customerAddress ?? "",
    customer_phone: customerPhone ?? "",
    customer_city: customerCity ?? "",
    shipper_name: shipperName ?? "",
    shipper_phone: shipperPhone ?? "",
    shipper_address: shipperAddress ?? "",
    shipper_city: shipperCity ?? "",
  });
  const [formError, setFormError] = React.useState<string | null>(null);

  const [deleteOpen, setDeleteOpen] = React.useState(false);

  const canCancel =
    (courier === "leopards" || courier === "postex") && cnNumber && (status === "booked" || status === "picked");

  async function refreshTracking() {
    setError(null);
    setPending(true);
    const result = await postJson(`/api/shipments/${shipmentId}/track`, "POST");
    setPending(false);
    if (!result.ok) {
      const message = result.error ?? "Something went wrong.";
      setError(message);
      toast.error(message);
      return;
    }
    toast.success("Tracking refreshed.");
    router.refresh();
  }

  async function cancelShipment() {
    setError(null);
    setPending(true);
    const result = await postJson(`/api/shipments/${shipmentId}/cancel`, "POST");
    setPending(false);
    if (!result.ok) {
      const message = result.error ?? "Something went wrong.";
      setError(message);
      toast.error(message);
      return;
    }
    toast.success("Booking cancelled.");
    router.refresh();
  }

  async function togglePanel(kind: "pod" | "activity" | "advice-history" | "verify" | "payment") {
    if (openPanel === kind) {
      setOpenPanel(null);
      return;
    }
    setOpenPanel(kind);
    if (panels[kind]) return;

    setPanels((prev) => ({ ...prev, [kind]: { loading: true, error: null, rows: null } }));
    try {
      const path =
        kind === "payment" ? `/api/shipments/${shipmentId}/payment-status` : `/api/shipments/${shipmentId}/${kind}`;
      const response = await fetch(path);
      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!response.ok) {
        const message = (payload?.error as { message?: string } | undefined)?.message ?? `Request failed (${response.status}).`;
        setPanels((prev) => ({ ...prev, [kind]: { loading: false, error: message, rows: null } }));
        return;
      }
      const rows: { label: string; value: string }[] =
        kind === "payment"
          ? Object.entries((payload?.payment as Record<string, unknown>) ?? {}).map(([label, value]) => ({
              label,
              value: typeof value === "boolean" ? (value ? "Yes" : "No") : String(value ?? "—"),
            }))
          : kind === "pod"
          ? Object.entries((payload?.pod as Record<string, unknown>) ?? {}).map(([label, value]) => ({
              label,
              value: String(value ?? "—"),
            }))
          : kind === "advice-history"
            ? ((payload?.entries as Record<string, unknown>[]) ?? []).map((entry, i) => ({
                label: `Remark ${i + 1}`,
                value: `${entry.remarks ?? ""} — ${entry.username ?? ""} (${entry.remarksDate ?? ""})`,
              }))
            : kind === "verify"
              ? [
                  { label: "Our CN #", value: String(payload?.our_cn_number ?? "—") },
                  ...Object.entries((payload?.record as Record<string, unknown>) ?? {}).map(([label, value]) => ({
                    label: `Leopards: ${label}`,
                    value: String(value ?? "—"),
                  })),
                  ...(payload?.record ? [] : [{ label: "Result", value: "Leopards has no record for this order." }]),
                ]
              : ((payload?.entries as Record<string, unknown>[]) ?? []).map((entry, i) => ({
                  label: `Entry ${i + 1}`,
                  value: `${entry.status ?? ""} — ${entry.shipperRemarks || entry.reason || ""} (${entry.courDate ?? ""})`,
                }));
      setPanels((prev) => ({ ...prev, [kind]: { loading: false, error: null, rows } }));
    } catch {
      setPanels((prev) => ({ ...prev, [kind]: { loading: false, error: "Network error — please try again.", rows: null } }));
    }
  }

  function openEdit() {
    setFormError(null);
    setEditForm({
      courier,
      cn_number: cnNumber ?? "",
      status: status ?? "",
      cod_amount: codAmount === null ? "" : String(codAmount),
      weight_grams: weightGrams === null ? "" : String(weightGrams),
      pieces: String(pieces),
      customer_address: customerAddress ?? "",
      customer_phone: customerPhone ?? "",
      customer_city: customerCity ?? "",
      shipper_name: shipperName ?? "",
      shipper_phone: shipperPhone ?? "",
      shipper_address: shipperAddress ?? "",
      shipper_city: shipperCity ?? "",
    });
    setEditOpen(true);
  }

  async function submitEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setPending(true);
    const result = await postJson(`/api/shipments/${shipmentId}`, "PATCH", {
      courier: editForm.courier,
      cn_number: editForm.cn_number.trim() || null,
      status: editForm.status || null,
      cod_amount: editForm.cod_amount === "" ? null : Number(editForm.cod_amount),
      weight_grams: editForm.weight_grams === "" ? null : Number(editForm.weight_grams),
      pieces: Number(editForm.pieces) || 1,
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
      setFormError(result.error ?? "Something went wrong.");
      return;
    }
    setEditOpen(false);
    router.refresh();
  }

  async function confirmDelete() {
    setPending(true);
    setFormError(null);
    const result = await postJson(`/api/shipments/${shipmentId}`, "DELETE");
    setPending(false);
    if (!result.ok) {
      setFormError(result.error ?? "Something went wrong.");
      return;
    }
    router.push("/courier");
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Actions</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {canRefresh && cnNumber && (
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={refreshTracking}>
              {pending ? <ThunderLoader className="mr-2 h-4 w-4" /> : null}
              {pending ? "Refreshing…" : "Refresh tracking"}
            </Button>
          )}
          {courier === "leopards" && cnNumber && (
            <>
              <Button type="button" size="sm" variant="outline" onClick={() => togglePanel("activity")}>
                Activity log
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => togglePanel("pod")}>
                Proof of delivery
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => togglePanel("verify")}>
                Verify with Leopards
              </Button>
            </>
          )}
          {courier === "postex" && cnNumber && (
            <>
              <Button type="button" size="sm" variant="outline" onClick={() => togglePanel("advice-history")}>
                Advice history
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => togglePanel("payment")}>
                COD payment status
              </Button>
            </>
          )}
          {canWrite && canCancel && (
            <Button type="button" size="sm" variant="outline" disabled={pending} onClick={cancelShipment}>
              Cancel booking
            </Button>
          )}
          {canWrite && (
            <Button type="button" size="sm" variant="outline" onClick={openEdit}>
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
                setDeleteOpen(true);
              }}
            >
              Delete
            </Button>
          )}
        </div>

        {openPanel &&
          (() => {
            const entry = panels[openPanel];
            return (
              <div className="rounded-md border p-3 text-xs">
                {!entry || entry.loading ? (
                  <p className="text-muted-foreground">Loading…</p>
                ) : entry.error ? (
                  <p className="text-destructive">{entry.error}</p>
                ) : !entry.rows || entry.rows.length === 0 ? (
                  <p className="text-muted-foreground">No data available.</p>
                ) : (
                  <dl className="space-y-1">
                    {entry.rows.map((row) => (
                      <div key={row.label} className="flex justify-between gap-4">
                        <dt className="text-muted-foreground">{row.label}</dt>
                        <dd className="text-right">{row.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            );
          })()}
      </CardContent>

      <Dialog open={editOpen} onOpenChange={(open) => !pending && setEditOpen(open)}>
        {editOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Edit shipment</DialogTitle>
              <DialogDescription>Manually correct courier, CN number, status or COD amount.</DialogDescription>
            </DialogHeader>
            <form onSubmit={submitEdit} className="space-y-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="shipment-courier">Courier</Label>
                  <Select
                    id="shipment-courier"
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
                  <Label htmlFor="shipment-status">Status</Label>
                  <Select
                    id="shipment-status"
                    value={editForm.status}
                    onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}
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
                  <Label htmlFor="shipment-cn">CN number</Label>
                  <Input
                    id="shipment-cn"
                    value={editForm.cn_number}
                    onChange={(e) => setEditForm({ ...editForm, cn_number: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="shipment-cod">COD amount</Label>
                  <Input
                    id="shipment-cod"
                    type="number"
                    min="0"
                    step="0.01"
                    value={editForm.cod_amount}
                    onChange={(e) => setEditForm({ ...editForm, cod_amount: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="shipment-weight">Weight (grams)</Label>
                  <Input
                    id="shipment-weight"
                    type="number"
                    min="0"
                    step="1"
                    value={editForm.weight_grams}
                    onChange={(e) => setEditForm({ ...editForm, weight_grams: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="shipment-pieces">Pieces</Label>
                  <Input
                    id="shipment-pieces"
                    type="number"
                    min="1"
                    step="1"
                    value={editForm.pieces}
                    onChange={(e) => setEditForm({ ...editForm, pieces: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="shipment-customer-phone">Customer contact</Label>
                  <Input
                    id="shipment-customer-phone"
                    value={editForm.customer_phone}
                    onChange={(e) => setEditForm({ ...editForm, customer_phone: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="shipment-customer-city">Customer city</Label>
                  <Input
                    id="shipment-customer-city"
                    value={editForm.customer_city}
                    onChange={(e) => setEditForm({ ...editForm, customer_city: e.target.value })}
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="shipment-customer-address">Customer address</Label>
                  <Input
                    id="shipment-customer-address"
                    value={editForm.customer_address}
                    onChange={(e) => setEditForm({ ...editForm, customer_address: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="shipment-shipper-name">Shipper name</Label>
                  <Input
                    id="shipment-shipper-name"
                    value={editForm.shipper_name}
                    onChange={(e) => setEditForm({ ...editForm, shipper_name: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="shipment-shipper-phone">Shipper contact number</Label>
                  <Input
                    id="shipment-shipper-phone"
                    value={editForm.shipper_phone}
                    onChange={(e) => setEditForm({ ...editForm, shipper_phone: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="shipment-shipper-city">Shipper city</Label>
                  <Input
                    id="shipment-shipper-city"
                    value={editForm.shipper_city}
                    onChange={(e) => setEditForm({ ...editForm, shipper_city: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="shipment-shipper-address">Shipper house address</Label>
                  <Input
                    id="shipment-shipper-address"
                    value={editForm.shipper_address}
                    onChange={(e) => setEditForm({ ...editForm, shipper_address: e.target.value })}
                  />
                </div>
              </div>
              {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEditOpen(false)} disabled={pending}>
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

      <Dialog open={deleteOpen} onOpenChange={(open) => !pending && setDeleteOpen(open)}>
        {deleteOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete shipment</DialogTitle>
              <DialogDescription>
                This permanently removes the shipment record{cnNumber ? ` (CN ${cnNumber})` : ""}. This cannot be undone.
              </DialogDescription>
            </DialogHeader>
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDeleteOpen(false)} disabled={pending}>
                Cancel
              </Button>
              <Button type="button" variant="destructive" disabled={pending} onClick={confirmDelete}>
                {pending ? "Deleting…" : "Delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </Card>
  );
}
