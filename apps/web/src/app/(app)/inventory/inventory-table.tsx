"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  INVENTORY_MOVEMENT_REASON_LABELS,
  INVENTORY_MOVEMENT_REASONS,
  type InventoryMovementReason,
} from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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

export interface LocationRow {
  id: string;
  name: string;
  is_default: boolean;
}

export interface InventoryItemRow {
  variantId: string;
  productId: string | null;
  productTitle: string | null;
  productStatus: string | null;
  productType: string | null;
  vendor: string | null;
  imageUrl: string | null;
  sku: string | null;
  option1: string | null;
  option2: string | null;
  price: number;
  cost: number | null;
  available: number;
  committed: number;
  reorderPoint: number;
  locationsCount: number;
}

type StockFilter = "all" | "low" | "out";

function formatCurrency(value: number): string {
  return `Rs ${value.toLocaleString("en-PK", { minimumFractionDigits: 0 })}`;
}

function variantLabel(row: InventoryItemRow): string {
  const parts = [row.option1, row.option2].filter(Boolean);
  return parts.length > 0 ? parts.join(" / ") : row.sku ?? "Default";
}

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

interface ItemFormState {
  title: string;
  sku: string;
  option1: string;
  option2: string;
  price: string;
  cost: string;
  reorderPoint: string;
  available: string;
}

const EMPTY_FORM: ItemFormState = {
  title: "",
  sku: "",
  option1: "",
  option2: "",
  price: "",
  cost: "",
  reorderPoint: "10",
  available: "0",
};

export function InventoryTable({
  rows,
  total,
  page,
  pageSize,
  stats,
  filters,
  locations,
  canAdjust,
  canWrite,
  canDelete,
}: {
  rows: InventoryItemRow[];
  total: number;
  page: number;
  pageSize: number;
  stats: { totalSkus: number; totalAvailable: number; lowStock: number; outOfStock: number };
  filters: { q: string; stock: StockFilter };
  locations: LocationRow[];
  canAdjust: boolean;
  canWrite: boolean;
  canDelete: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [search, setSearch] = React.useState(filters.q);

  const [reorderEdits, setReorderEdits] = React.useState<Record<string, string>>({});
  const [savingReorder, setSavingReorder] = React.useState<string | null>(null);

  const [addOpen, setAddOpen] = React.useState(false);
  const [addForm, setAddForm] = React.useState<ItemFormState>(EMPTY_FORM);

  const [editTarget, setEditTarget] = React.useState<InventoryItemRow | null>(null);
  const [editForm, setEditForm] = React.useState<ItemFormState>(EMPTY_FORM);

  const [deleteTarget, setDeleteTarget] = React.useState<InventoryItemRow | null>(null);

  const [adjustTarget, setAdjustTarget] = React.useState<InventoryItemRow | null>(null);
  const [locationId, setLocationId] = React.useState("");
  const [delta, setDelta] = React.useState("");
  const [reason, setReason] = React.useState<InventoryMovementReason>("correction");

  const [pending, setPending] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  function updateParams(updates: Record<string, string | undefined>) {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  function goToPage(nextPage: number) {
    const params = new URLSearchParams(searchParams.toString());
    if (nextPage > 1) params.set("page", String(nextPage));
    else params.delete("page");
    router.push(`${pathname}?${params.toString()}`);
  }

  function onSearchSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    updateParams({ q: search.trim() || undefined });
  }

  async function saveReorderPoint(row: InventoryItemRow) {
    const raw = reorderEdits[row.variantId];
    if (raw === undefined) return;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) return;
    if (value === row.reorderPoint) {
      setReorderEdits((prev) => {
        const next = { ...prev };
        delete next[row.variantId];
        return next;
      });
      return;
    }
    setSavingReorder(row.variantId);
    const result = await postJson(`/api/inventory/items/${row.variantId}`, "PATCH", { reorder_point: value });
    setSavingReorder(null);
    if (result.ok) {
      setReorderEdits((prev) => {
        const next = { ...prev };
        delete next[row.variantId];
        return next;
      });
      router.refresh();
    }
  }

  function openEdit(row: InventoryItemRow) {
    setFormError(null);
    setEditForm({
      title: row.productTitle ?? "",
      sku: row.sku ?? "",
      option1: row.option1 ?? "",
      option2: row.option2 ?? "",
      price: String(row.price),
      cost: row.cost === null ? "" : String(row.cost),
      reorderPoint: String(row.reorderPoint),
      available: "",
    });
    setEditTarget(row);
  }

  function validateForm(form: ItemFormState, requireTitle: boolean): string | null {
    if (requireTitle && !form.title.trim()) return "Title is required.";
    const price = Number(form.price);
    if (!Number.isFinite(price) || price < 0) return "Price must be a non-negative number.";
    if (form.cost !== "" && (!Number.isFinite(Number(form.cost)) || Number(form.cost) < 0)) {
      return "Cost must be a non-negative number.";
    }
    if (form.reorderPoint !== "" && (!Number.isInteger(Number(form.reorderPoint)) || Number(form.reorderPoint) < 0)) {
      return "Reorder point must be a non-negative whole number.";
    }
    return null;
  }

  async function submitAdd(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validationError = validateForm(addForm, true);
    if (validationError) {
      setFormError(validationError);
      return;
    }
    setFormError(null);
    setPending(true);
    const result = await postJson("/api/inventory/items", "POST", {
      title: addForm.title.trim(),
      sku: addForm.sku.trim() || null,
      option1: addForm.option1.trim() || null,
      option2: addForm.option2.trim() || null,
      price: Number(addForm.price),
      cost: addForm.cost !== "" ? Number(addForm.cost) : null,
      reorder_point: addForm.reorderPoint !== "" ? Number(addForm.reorderPoint) : null,
      available: addForm.available !== "" ? Number(addForm.available) : 0,
    });
    setPending(false);
    if (!result.ok) {
      setFormError(result.error ?? "Something went wrong.");
      return;
    }
    setAddOpen(false);
    setAddForm(EMPTY_FORM);
    router.refresh();
  }

  async function submitEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editTarget) return;
    const validationError = validateForm(editForm, true);
    if (validationError) {
      setFormError(validationError);
      return;
    }
    setFormError(null);
    setPending(true);
    const result = await postJson(`/api/inventory/items/${editTarget.variantId}`, "PATCH", {
      title: editForm.title.trim(),
      sku: editForm.sku.trim() || null,
      option1: editForm.option1.trim() || null,
      option2: editForm.option2.trim() || null,
      price: Number(editForm.price),
      cost: editForm.cost !== "" ? Number(editForm.cost) : null,
      reorder_point: editForm.reorderPoint !== "" ? Number(editForm.reorderPoint) : null,
    });
    setPending(false);
    if (!result.ok) {
      setFormError(result.error ?? "Something went wrong.");
      return;
    }
    setEditTarget(null);
    router.refresh();
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setPending(true);
    setFormError(null);
    const result = await postJson(`/api/inventory/items/${deleteTarget.variantId}`, "DELETE");
    setPending(false);
    if (!result.ok) {
      setFormError(result.error ?? "Something went wrong.");
      return;
    }
    setDeleteTarget(null);
    router.refresh();
  }

  function openAdjust(row: InventoryItemRow) {
    setAdjustTarget(row);
    setLocationId(locations.find((l) => l.is_default)?.id ?? locations[0]?.id ?? "");
    setDelta("");
    setReason("correction");
    setFormError(null);
  }

  async function submitAdjust(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!adjustTarget) return;
    const deltaValue = Number(delta);
    if (!Number.isInteger(deltaValue) || deltaValue === 0) {
      setFormError("Enter a non-zero whole number (positive to add stock, negative to remove).");
      return;
    }
    if (!locationId) {
      setFormError("Select a location.");
      return;
    }
    setPending(true);
    setFormError(null);
    const result = await postJson("/api/inventory/adjust", "POST", {
      variant_id: adjustTarget.variantId,
      location_id: locationId,
      delta: deltaValue,
      reason,
    });
    setPending(false);
    if (!result.ok) {
      setFormError(result.error ?? "Something went wrong.");
      return;
    }
    setAdjustTarget(null);
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Total SKUs</p>
            <p className="text-2xl font-semibold">{stats.totalSkus}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Units available</p>
            <p className="text-2xl font-semibold">{stats.totalAvailable}</p>
          </CardContent>
        </Card>
        <Card className={stats.lowStock > 0 ? "border-amber-200 bg-amber-50" : undefined}>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Low stock</p>
            <p className="text-2xl font-semibold text-amber-700">{stats.lowStock}</p>
          </CardContent>
        </Card>
        <Card className={stats.outOfStock > 0 ? "border-red-200 bg-red-50" : undefined}>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Out of stock</p>
            <p className="text-2xl font-semibold text-destructive">{stats.outOfStock}</p>
          </CardContent>
        </Card>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <form onSubmit={onSearchSubmit} className="flex items-end gap-2">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground" htmlFor="inventory-search">
                Search
              </label>
              <Input
                id="inventory-search"
                placeholder="Product, SKU or variant"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-56"
              />
            </div>
            <Button type="submit" variant="outline" size="sm">
              Search
            </Button>
          </form>

          <div className="flex gap-1">
            {(["all", "low", "out"] as StockFilter[]).map((option) => (
              <Button
                key={option}
                type="button"
                size="sm"
                variant={filters.stock === option ? "default" : "outline"}
                onClick={() => updateParams({ stock: option === "all" ? undefined : option })}
              >
                {option === "all" ? "All" : option === "low" ? "Low stock" : "Out of stock"}
              </Button>
            ))}
          </div>

          {(filters.q || filters.stock !== "all") && (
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

        {canWrite && (
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setFormError(null);
              setAddForm(EMPTY_FORM);
              setAddOpen(true);
            }}
          >
            Add item
          </Button>
        )}
      </div>

      <div className="rounded-md border">
        <Table>
          <TableHeader className="sticky top-0 bg-card">
            <TableRow>
              <TableHead>Item</TableHead>
              <TableHead>SKU</TableHead>
              <TableHead className="text-right">Price</TableHead>
              <TableHead className="text-right">Available</TableHead>
              <TableHead className="text-right">Committed</TableHead>
              <TableHead className="text-right">Reorder point</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={7} className="text-center text-sm text-muted-foreground">
                  No items found.
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => {
                const low = row.available > 0 && row.available <= row.reorderPoint;
                const out = row.available <= 0;
                return (
                  <TableRow key={row.variantId}>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        {row.imageUrl ? (
                          <img
                            src={row.imageUrl}
                            alt=""
                            className="h-10 w-10 rounded-md border object-cover"
                          />
                        ) : (
                          <div className="h-10 w-10 rounded-md border bg-muted" />
                        )}
                        <div>
                          <Link href={`/inventory/${row.variantId}`} className="font-medium hover:underline">
                            {row.productTitle ?? "Untitled product"}
                          </Link>
                          <div className="text-xs text-muted-foreground">{variantLabel(row)}</div>
                        </div>
                        {out && <Badge className="border-transparent bg-red-100 text-red-800">Out</Badge>}
                        {!out && low && <Badge className="border-transparent bg-amber-100 text-amber-800">Low</Badge>}
                      </div>
                    </TableCell>
                    <TableCell className="text-muted-foreground">{row.sku ?? "—"}</TableCell>
                    <TableCell className="text-right">{formatCurrency(row.price)}</TableCell>
                    <TableCell className="text-right">
                      <span className={low || out ? "font-semibold text-amber-700" : ""}>{row.available}</span>
                    </TableCell>
                    <TableCell className="text-right text-muted-foreground">{row.committed}</TableCell>
                    <TableCell className="text-right">
                      {canWrite ? (
                        <Input
                          type="number"
                          min="0"
                          step="1"
                          className="ml-auto w-20 text-right"
                          value={reorderEdits[row.variantId] ?? String(row.reorderPoint)}
                          disabled={savingReorder === row.variantId}
                          onChange={(e) =>
                            setReorderEdits((prev) => ({ ...prev, [row.variantId]: e.target.value }))
                          }
                          onBlur={() => saveReorderPoint(row)}
                        />
                      ) : (
                        row.reorderPoint
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        {canAdjust && (
                          <Button type="button" size="sm" variant="outline" onClick={() => openAdjust(row)}>
                            Adjust
                          </Button>
                        )}
                        {canWrite && (
                          <Button type="button" size="sm" variant="outline" onClick={() => openEdit(row)}>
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
                              setDeleteTarget(row);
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
          {total === 0 ? "0 items" : `Showing ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total}`}
        </span>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" disabled={page <= 1} onClick={() => goToPage(page - 1)}>
            Previous
          </Button>
          <Button type="button" variant="outline" size="sm" disabled={page >= totalPages} onClick={() => goToPage(page + 1)}>
            Next
          </Button>
        </div>
      </div>

      <Dialog open={addOpen} onOpenChange={(open) => !pending && setAddOpen(open)}>
        {addOpen && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add item</DialogTitle>
              <DialogDescription>Creates a new product and variant, managed in the Hub.</DialogDescription>
            </DialogHeader>
            <form onSubmit={submitAdd} className="space-y-4">
              <ItemFormFields form={addForm} setForm={setAddForm} showAvailable />
              {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setAddOpen(false)} disabled={pending}>
                  Cancel
                </Button>
                <Button type="submit" disabled={pending}>
                  {pending ? "Saving…" : "Add item"}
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
              <DialogTitle>Edit item</DialogTitle>
              <DialogDescription>{variantLabel(editTarget)}</DialogDescription>
            </DialogHeader>
            <form onSubmit={submitEdit} className="space-y-4">
              <ItemFormFields form={editForm} setForm={setEditForm} showAvailable={false} />
              {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setEditTarget(null)} disabled={pending}>
                  Cancel
                </Button>
                <Button type="submit" disabled={pending}>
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
              <DialogTitle>Delete item</DialogTitle>
              <DialogDescription>
                Remove "{deleteTarget.productTitle ?? "this item"}" ({variantLabel(deleteTarget)}) from the Inventory
                list? Stock and movement history are kept for records.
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

      <Dialog open={adjustTarget !== null} onOpenChange={(open) => !pending && !open && setAdjustTarget(null)}>
        {adjustTarget && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Adjust stock</DialogTitle>
              <DialogDescription>
                {adjustTarget.productTitle ? `${adjustTarget.productTitle} — ` : ""}
                {variantLabel(adjustTarget)}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitAdjust} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="adjust-location">Location</Label>
                <Select id="adjust-location" value={locationId} onChange={(e) => setLocationId(e.target.value)} required>
                  {locations.map((location) => (
                    <option key={location.id} value={location.id}>
                      {location.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="adjust-delta">Change in stock</Label>
                <Input
                  id="adjust-delta"
                  type="number"
                  value={delta}
                  onChange={(e) => setDelta(e.target.value)}
                  placeholder="e.g. 10 or -3"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="adjust-reason">Reason</Label>
                <Select id="adjust-reason" value={reason} onChange={(e) => setReason(e.target.value as InventoryMovementReason)} required>
                  {INVENTORY_MOVEMENT_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {INVENTORY_MOVEMENT_REASON_LABELS[r]}
                    </option>
                  ))}
                </Select>
              </div>
              {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setAdjustTarget(null)} disabled={pending}>
                  Cancel
                </Button>
                <Button type="submit" disabled={pending}>
                  {pending ? "Saving…" : "Save"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function ItemFormFields({
  form,
  setForm,
  showAvailable,
}: {
  form: ItemFormState;
  setForm: React.Dispatch<React.SetStateAction<ItemFormState>>;
  showAvailable: boolean;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <div className="space-y-2 sm:col-span-2">
        <Label htmlFor="item-title">Product title</Label>
        <Input id="item-title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="item-sku">SKU</Label>
        <Input id="item-sku" value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="item-option1">Variant (e.g. color)</Label>
        <Input id="item-option1" value={form.option1} onChange={(e) => setForm({ ...form, option1: e.target.value })} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="item-option2">Variant (e.g. size)</Label>
        <Input id="item-option2" value={form.option2} onChange={(e) => setForm({ ...form, option2: e.target.value })} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="item-price">Price</Label>
        <Input id="item-price" type="number" min="0" step="0.01" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} required />
      </div>
      <div className="space-y-2">
        <Label htmlFor="item-cost">Cost</Label>
        <Input id="item-cost" type="number" min="0" step="0.01" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="item-reorder">Reorder point</Label>
        <Input id="item-reorder" type="number" min="0" step="1" value={form.reorderPoint} onChange={(e) => setForm({ ...form, reorderPoint: e.target.value })} />
      </div>
      {showAvailable && (
        <div className="space-y-2">
          <Label htmlFor="item-available">Initial stock</Label>
          <Input id="item-available" type="number" min="0" step="1" value={form.available} onChange={(e) => setForm({ ...form, available: e.target.value })} />
        </div>
      )}
    </div>
  );
}
