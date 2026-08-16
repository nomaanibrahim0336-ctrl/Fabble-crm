"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { type FailedDeliveryCost } from "@fabble/shared";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

interface Props {
  canEdit: boolean;
  onMutated?: () => void;
}

interface FailedDeliveryCostWithOrder extends FailedDeliveryCost {
  orders?: { order_number: string } | null;
}

function fmt(n: number) {
  return "PKR " + n.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

async function apiJson(url: string, method: string, body?: unknown) {
  return fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

interface FormState {
  order_id: string;
  reverse_shipping_cost: string;
  restocking_fee: string;
  notes: string;
}

function emptyForm(): FormState {
  return { order_id: "", reverse_shipping_cost: "", restocking_fee: "", notes: "" };
}

function FailedDeliveryDialog({
  initial,
  onClose,
  onSaved,
}: {
  initial?: FailedDeliveryCostWithOrder;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FormState>(
    initial
      ? {
          order_id: initial.order_id,
          reverse_shipping_cost: String(initial.reverse_shipping_cost),
          restocking_fee: String(initial.restocking_fee),
          notes: initial.notes ?? "",
        }
      : emptyForm(),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const payload = initial
      ? {
          reverse_shipping_cost: parseFloat(form.reverse_shipping_cost),
          restocking_fee: parseFloat(form.restocking_fee),
          notes: form.notes.trim() || null,
        }
      : {
          order_id: form.order_id.trim(),
          reverse_shipping_cost: parseFloat(form.reverse_shipping_cost),
          restocking_fee: parseFloat(form.restocking_fee),
          notes: form.notes.trim() || null,
        };
    try {
      const res = initial
        ? await apiJson(`/api/accounting/failed-delivery/${initial.id}`, "PATCH", payload)
        : await apiJson("/api/accounting/failed-delivery", "POST", payload);
      if (!res.ok) {
        const data = (await res.json()) as { error?: { message?: string } };
        setError(data.error?.message ?? "Could not save.");
        return;
      }
      toast.success(initial ? "Failed delivery cost updated." : "Failed delivery cost recorded.");
      onSaved();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{initial ? "Edit failed delivery cost" : "Record failed delivery cost"}</DialogTitle>
          </DialogHeader>

          {!initial && (
            <div className="space-y-1.5">
              <Label htmlFor="fd-order">Order ID (UUID)</Label>
              <Input
                id="fd-order"
                required
                value={form.order_id}
                onChange={(e) => setForm((f) => ({ ...f, order_id: e.target.value }))}
                placeholder="Paste the order UUID"
              />
              <p className="text-xs text-muted-foreground">One entry per order — duplicate orders are rejected.</p>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="fd-reverse">Reverse Shipping (PKR)</Label>
              <Input
                id="fd-reverse"
                type="number"
                min={0}
                step={0.01}
                required
                value={form.reverse_shipping_cost}
                onChange={(e) => setForm((f) => ({ ...f, reverse_shipping_cost: e.target.value }))}
                placeholder="0.00"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fd-restock">Restocking Fee (PKR)</Label>
              <Input
                id="fd-restock"
                type="number"
                min={0}
                step={0.01}
                required
                value={form.restocking_fee}
                onChange={(e) => setForm((f) => ({ ...f, restocking_fee: e.target.value }))}
                placeholder="0.00"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="fd-notes">Notes (optional)</Label>
            <Textarea
              id="fd-notes"
              maxLength={500}
              rows={2}
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              placeholder="Reason for failed delivery, courier details, etc."
            />
          </div>

          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function FailedDeliveryTable({ canEdit, onMutated }: Props) {
  const router = useRouter();
  const [items, setItems] = useState<FailedDeliveryCostWithOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<FailedDeliveryCostWithOrder | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/accounting/failed-delivery", { cache: "no-store" });
      if (!res.ok) { setError("Could not load failed delivery costs."); return; }
      const data = (await res.json()) as { items: FailedDeliveryCostWithOrder[] };
      setItems(data.items);
      setError(null);
    } catch {
      setError("Network error.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  function onSaved() {
    setAdding(false);
    setEditing(null);
    void load();
    onMutated?.();
    router.refresh();
  }

  function handleDelete(id: string) {
    startTransition(async () => {
      setDeletingId(id);
      try {
        await fetch(`/api/accounting/failed-delivery/${id}`, { method: "DELETE" });
        toast.success("Failed delivery cost deleted.");
        void load();
        onMutated?.();
        router.refresh();
      } finally {
        setDeletingId(null);
      }
    });
  }

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4 space-y-0">
          <CardTitle className="text-base">Failed Delivery Costs</CardTitle>
          {canEdit && (
            <Button size="sm" onClick={() => setAdding(true)}>Record cost</Button>
          )}
        </CardHeader>
        <CardContent>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No failed delivery costs recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order</TableHead>
                    <TableHead className="text-right">Reverse Shipping</TableHead>
                    <TableHead className="text-right">Restocking Fee</TableHead>
                    <TableHead className="text-right">Total Loss</TableHead>
                    <TableHead>Notes</TableHead>
                    {canEdit && <TableHead />}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="whitespace-nowrap text-sm font-medium">
                        {item.orders?.order_number ?? item.order_id.slice(0, 8) + "…"}
                      </TableCell>
                      <TableCell className="text-right text-sm tabular-nums">{fmt(item.reverse_shipping_cost)}</TableCell>
                      <TableCell className="text-right text-sm tabular-nums">{fmt(item.restocking_fee)}</TableCell>
                      <TableCell className="text-right text-sm font-semibold tabular-nums text-destructive">{fmt(item.total_failed_loss)}</TableCell>
                      <TableCell className="max-w-xs truncate text-sm text-muted-foreground">{item.notes ?? "—"}</TableCell>
                      {canEdit && (
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            <Button size="sm" variant="outline" onClick={() => setEditing(item)}>Edit</Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={deletingId === item.id}
                              onClick={() => handleDelete(item.id)}
                              className="text-destructive hover:text-destructive"
                            >
                              {deletingId === item.id ? "Deleting…" : "Delete"}
                            </Button>
                          </div>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {adding && <FailedDeliveryDialog onClose={() => setAdding(false)} onSaved={onSaved} />}
      {editing && <FailedDeliveryDialog initial={editing} onClose={() => setEditing(null)} onSaved={onSaved} />}
    </>
  );
}
