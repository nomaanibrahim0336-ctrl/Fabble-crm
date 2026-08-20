"use client";

import * as React from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, ChevronRight } from "lucide-react";
import { toast } from "sonner";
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
import { formatCurrency } from "@/lib/format";
import { postJson } from "@/lib/http";

export interface LocationRow {
  id: string;
  name: string;
  is_default: boolean;
}

export interface SizeLeaf {
  variantId: string;
  sizeLabel: string;
  sku: string | null;
  price: number;
  cost: number | null;
  available: number;
  committed: number;
  reorderPoint: number;
}

export interface ColorGroup {
  color: string;
  sizes: SizeLeaf[];
  available: number;
  committed: number;
  urgency: number;
}

export interface ProductGroup {
  productId: string;
  productTitle: string;
  imageUrl: string | null;
  vendor: string | null;
  colors: ColorGroup[];
  skuCount: number;
  available: number;
  committed: number;
  urgency: number;
}

type StockFilter = "all" | "low" | "out";
type ExpandMode = "auto" | "manual";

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

interface EditTarget {
  variantId: string;
  productTitle: string;
  color: string;
  size: string;
}

export function InventoryTree({
  groups,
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
  groups: ProductGroup[];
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
  const [expandMode, setExpandMode] = React.useState<ExpandMode>("auto");
  const [overrides, setOverrides] = React.useState<Record<string, boolean>>({});

  const filtersActive = filters.q !== "" || filters.stock !== "all";

  React.useEffect(() => {
    setOverrides({});
  }, [filters.q, filters.stock]);

  function isOpen(key: string): boolean {
    if (key in overrides) return overrides[key]!;
    return expandMode === "auto" && filtersActive;
  }

  function toggle(key: string) {
    setOverrides((prev) => ({ ...prev, [key]: !isOpen(key) }));
  }

  const [reorderEdits, setReorderEdits] = React.useState<Record<string, string>>({});
  const [savingReorder, setSavingReorder] = React.useState<string | null>(null);

  const [addOpen, setAddOpen] = React.useState(false);
  const [addForm, setAddForm] = React.useState<ItemFormState>(EMPTY_FORM);

  const [editTarget, setEditTarget] = React.useState<EditTarget | null>(null);
  const [editForm, setEditForm] = React.useState<ItemFormState>(EMPTY_FORM);

  const [deleteTarget, setDeleteTarget] = React.useState<EditTarget | null>(null);
  const [deleteProductTarget, setDeleteProductTarget] = React.useState<{
    productId: string;
    productTitle: string;
    skuCount: number;
  } | null>(null);

  const [adjustTarget, setAdjustTarget] = React.useState<EditTarget | null>(null);
  const [locationId, setLocationId] = React.useState("");
  const [delta, setDelta] = React.useState("");
  const [reason, setReason] = React.useState<InventoryMovementReason>("correction");
  const [unitCost, setUnitCost] = React.useState("");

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

  function clearReorderEdit(variantId: string) {
    setReorderEdits((prev) => {
      const next = { ...prev };
      delete next[variantId];
      return next;
    });
  }

  async function saveReorderPoint(leaf: SizeLeaf) {
    const raw = reorderEdits[leaf.variantId];
    if (raw === undefined) return;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0) return;
    if (value === leaf.reorderPoint) {
      clearReorderEdit(leaf.variantId);
      return;
    }
    setSavingReorder(leaf.variantId);
    const result = await postJson(`/api/inventory/items/${leaf.variantId}`, "PATCH", { reorder_point: value });
    setSavingReorder(null);
    if (result.ok) {
      clearReorderEdit(leaf.variantId);
      toast.success("Reorder point updated.");
      router.refresh();
    }
  }

  function openEdit(product: ProductGroup, color: ColorGroup, leaf: SizeLeaf) {
    setFormError(null);
    setEditForm({
      title: product.productTitle,
      sku: leaf.sku ?? "",
      option1: color.color === "Default" ? "" : color.color,
      option2: leaf.sizeLabel === "Default" || leaf.sizeLabel === leaf.sku ? "" : leaf.sizeLabel,
      price: String(leaf.price),
      cost: leaf.cost === null ? "" : String(leaf.cost),
      reorderPoint: String(leaf.reorderPoint),
      available: "",
    });
    setEditTarget({ variantId: leaf.variantId, productTitle: product.productTitle, color: color.color, size: leaf.sizeLabel });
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
    toast.success("Item added.");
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
    toast.success("Item updated.");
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
    toast.success("Item deleted.");
    router.refresh();
  }

  async function confirmDeleteProduct() {
    if (!deleteProductTarget) return;
    setPending(true);
    setFormError(null);
    const result = await postJson(`/api/inventory/products/${deleteProductTarget.productId}`, "DELETE");
    setPending(false);
    if (!result.ok) {
      setFormError(result.error ?? "Something went wrong.");
      return;
    }
    setDeleteProductTarget(null);
    toast.success(`"${deleteProductTarget.productTitle}" deleted.`);
    router.refresh();
  }

  function openAdjust(target: EditTarget) {
    setAdjustTarget(target);
    setLocationId(locations.find((l) => l.is_default)?.id ?? locations[0]?.id ?? "");
    setDelta("");
    setReason("correction");
    setUnitCost("");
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
    let unitCostValue: number | undefined;
    if (reason === "purchase") {
      if (deltaValue <= 0) {
        setFormError("A purchase adds stock — enter a positive quantity.");
        return;
      }
      unitCostValue = Number(unitCost);
      if (!Number.isFinite(unitCostValue) || unitCostValue < 0 || unitCost.trim() === "") {
        setFormError("Enter the per-unit purchase cost (drives weighted-average cost).");
        return;
      }
    }
    setPending(true);
    setFormError(null);
    const result = await postJson("/api/inventory/adjust", "POST", {
      variant_id: adjustTarget.variantId,
      location_id: locationId,
      delta: deltaValue,
      reason,
      ...(unitCostValue !== undefined ? { unit_cost: unitCostValue } : {}),
    });
    setPending(false);
    if (!result.ok) {
      setFormError(result.error ?? "Something went wrong.");
      return;
    }
    setAdjustTarget(null);
    toast.success("Stock adjusted.");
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
                placeholder="Product, SKU, color or size"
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

          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Expand</label>
            <div className="flex gap-1">
              <Button
                type="button"
                size="sm"
                variant={expandMode === "auto" ? "default" : "outline"}
                onClick={() => {
                  setExpandMode("auto");
                  setOverrides({});
                }}
              >
                Auto
              </Button>
              <Button
                type="button"
                size="sm"
                variant={expandMode === "manual" ? "default" : "outline"}
                onClick={() => {
                  setExpandMode("manual");
                  setOverrides({});
                }}
              >
                Manual
              </Button>
            </div>
          </div>

          {filtersActive && (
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
            data-testid="inventory-add-item-button"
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

      <div className="space-y-2">
        {groups.length === 0 ? (
          <p className="rounded-md border p-4 text-center text-sm text-muted-foreground">No products found.</p>
        ) : (
          groups.map((product) => {
            const productKey = `p:${product.productId}`;
            const hasOut = product.colors.some((c) => c.sizes.some((s) => s.available <= 0));
            const hasLow = product.colors.some((c) => c.sizes.some((s) => s.available > 0 && s.available <= s.reorderPoint));
            const productOpen = isOpen(productKey);
            return (
              <div key={product.productId} className="rounded-md border">
                <div className="flex w-full items-center gap-2">
                  <button
                    type="button"
                    onClick={() => toggle(productKey)}
                    className="flex flex-1 items-center gap-3 p-3 text-left hover:bg-muted/40"
                  >
                    {productOpen ? (
                      <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                    )}
                    {product.imageUrl ? (
                      <Image
                        src={product.imageUrl}
                        alt=""
                        width={40}
                        height={40}
                        className="h-10 w-10 shrink-0 rounded-md border object-cover"
                      />
                    ) : (
                      <div className="h-10 w-10 shrink-0 rounded-md border bg-muted" />
                    )}
                    <div className="flex-1">
                      <div className="font-medium">{product.productTitle}</div>
                      <div className="text-xs text-muted-foreground">
                        {product.colors.length} color{product.colors.length === 1 ? "" : "s"} · {product.skuCount} size
                        {product.skuCount === 1 ? "" : "s"}
                        {product.vendor ? ` · ${product.vendor}` : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {hasOut && <Badge className="border-transparent bg-red-100 text-red-800">Out</Badge>}
                      {!hasOut && hasLow && <Badge className="border-transparent bg-amber-100 text-amber-800">Low</Badge>}
                      <div className="text-right text-sm">
                        <div className="font-medium">{product.available} available</div>
                        <div className="text-xs text-muted-foreground">{product.committed} committed</div>
                      </div>
                    </div>
                  </button>
                  {canDelete && (
                    <Button
                      data-testid={`inventory-delete-product-${product.productId}`}
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="mr-3 shrink-0"
                      onClick={() => {
                        setFormError(null);
                        setDeleteProductTarget({
                          productId: product.productId,
                          productTitle: product.productTitle,
                          skuCount: product.skuCount,
                        });
                      }}
                    >
                      Delete product
                    </Button>
                  )}
                </div>

                {productOpen && (
                  <div className="divide-y border-t">
                    {product.colors.map((color) => {
                      const colorKey = `c:${product.productId}:${color.color}`;
                      const colorOpen = isOpen(colorKey);
                      const colorOut = color.sizes.some((s) => s.available <= 0);
                      const colorLow = color.sizes.some((s) => s.available > 0 && s.available <= s.reorderPoint);
                      return (
                        <div key={color.color}>
                          <button
                            type="button"
                            onClick={() => toggle(colorKey)}
                            className="flex w-full items-center gap-3 bg-muted/20 py-2 pl-9 pr-3 text-left hover:bg-muted/40"
                          >
                            {colorOpen ? (
                              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            )}
                            <div className="flex-1 text-sm font-medium">{color.color}</div>
                            <div className="flex items-center gap-2">
                              {colorOut && <Badge className="border-transparent bg-red-100 text-red-800">Out</Badge>}
                              {!colorOut && colorLow && (
                                <Badge className="border-transparent bg-amber-100 text-amber-800">Low</Badge>
                              )}
                              <div className="text-right text-xs text-muted-foreground">
                                {color.available} available · {color.committed} committed
                              </div>
                            </div>
                          </button>

                          {colorOpen && (
                            <div className="border-t pl-9">
                              <Table>
                                <TableHeader>
                                  <TableRow>
                                    <TableHead>Size</TableHead>
                                    <TableHead>SKU</TableHead>
                                    <TableHead className="text-right">Price</TableHead>
                                    <TableHead className="text-right">Available</TableHead>
                                    <TableHead className="text-right">Committed</TableHead>
                                    <TableHead className="text-right">Reorder point</TableHead>
                                    <TableHead className="text-right">Actions</TableHead>
                                  </TableRow>
                                </TableHeader>
                                <TableBody>
                                  {color.sizes.map((leaf) => {
                                    const low = leaf.available > 0 && leaf.available <= leaf.reorderPoint;
                                    const out = leaf.available <= 0;
                                    const target: EditTarget = {
                                      variantId: leaf.variantId,
                                      productTitle: product.productTitle,
                                      color: color.color,
                                      size: leaf.sizeLabel,
                                    };
                                    return (
                                      <TableRow key={leaf.variantId}>
                                        <TableCell className="font-medium">
                                          <Link href={`/inventory/${leaf.variantId}`} className="hover:underline">
                                            {leaf.sizeLabel}
                                          </Link>
                                        </TableCell>
                                        <TableCell className="text-muted-foreground">{leaf.sku ?? "—"}</TableCell>
                                        <TableCell className="text-right">{formatCurrency(leaf.price)}</TableCell>
                                        <TableCell className="text-right">
                                          <span className={low || out ? "font-semibold text-amber-700" : ""}>
                                            {leaf.available}
                                          </span>
                                        </TableCell>
                                        <TableCell className="text-right text-muted-foreground">{leaf.committed}</TableCell>
                                        <TableCell className="text-right">
                                          {canWrite ? (
                                            <Input
                                              type="number"
                                              min="0"
                                              step="1"
                                              className="ml-auto w-20 text-right"
                                              value={reorderEdits[leaf.variantId] ?? String(leaf.reorderPoint)}
                                              disabled={savingReorder === leaf.variantId}
                                              onChange={(e) =>
                                                setReorderEdits((prev) => ({ ...prev, [leaf.variantId]: e.target.value }))
                                              }
                                              onBlur={() => saveReorderPoint(leaf)}
                                            />
                                          ) : (
                                            leaf.reorderPoint
                                          )}
                                        </TableCell>
                                        <TableCell className="text-right">
                                          <div className="flex justify-end gap-1">
                                            {canAdjust && (
                                              <Button data-testid={`inventory-adjust-${target.variantId}`} type="button" size="sm" variant="outline" onClick={() => openAdjust(target)}>
                                                Adjust
                                              </Button>
                                            )}
                                            {canWrite && (
                                              <Button
                                                type="button"
                                                size="sm"
                                                variant="outline"
                                                onClick={() => openEdit(product, color, leaf)}
                                              >
                                                Edit
                                              </Button>
                                            )}
                                            {canDelete && (
                                              <Button
                                                data-testid={`inventory-delete-${target.variantId}`}
                                                type="button"
                                                size="sm"
                                                variant="ghost"
                                                onClick={() => {
                                                  setFormError(null);
                                                  setDeleteTarget(target);
                                                }}
                                              >
                                                Delete
                                              </Button>
                                            )}
                                          </div>
                                        </TableCell>
                                      </TableRow>
                                    );
                                  })}
                                </TableBody>
                              </Table>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          {total === 0 ? "0 products" : `Showing ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} of ${total} products`}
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
              <DialogDescription>Creates a new product, color and size, managed in the Hub.</DialogDescription>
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
              <DialogDescription>
                {editTarget.productTitle} — {editTarget.color} / {editTarget.size}
              </DialogDescription>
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
                Remove "{deleteTarget.productTitle}" ({deleteTarget.color} / {deleteTarget.size}) from the Inventory
                list? Stock and movement history are kept for records.
              </DialogDescription>
            </DialogHeader>
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)} disabled={pending}>
                Cancel
              </Button>
              <Button data-testid="inventory-delete-confirm-button" type="button" variant="destructive" disabled={pending} onClick={confirmDelete}>
                {pending ? "Deleting…" : "Delete"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      <Dialog
        open={deleteProductTarget !== null}
        onOpenChange={(open) => !pending && !open && setDeleteProductTarget(null)}
      >
        {deleteProductTarget && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Delete entire product</DialogTitle>
              <DialogDescription>
                Remove &ldquo;{deleteProductTarget.productTitle}&rdquo; and all {deleteProductTarget.skuCount} of its size
                {deleteProductTarget.skuCount === 1 ? "" : "s"} across every color from the Inventory list at once?
                Stock and movement history are kept for records.
              </DialogDescription>
            </DialogHeader>
            {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDeleteProductTarget(null)} disabled={pending}>
                Cancel
              </Button>
              <Button
                data-testid="inventory-delete-product-confirm-button"
                type="button"
                variant="destructive"
                disabled={pending}
                onClick={confirmDeleteProduct}
              >
                {pending ? "Deleting…" : `Delete product (${deleteProductTarget.skuCount} item${deleteProductTarget.skuCount === 1 ? "" : "s"})`}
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
                {adjustTarget.productTitle} — {adjustTarget.color} / {adjustTarget.size}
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
              {reason === "purchase" && (
                <div className="space-y-2">
                  <Label htmlFor="adjust-unit-cost">Purchase cost per unit (PKR)</Label>
                  <Input
                    id="adjust-unit-cost"
                    type="number"
                    min={0}
                    step="0.01"
                    value={unitCost}
                    onChange={(e) => setUnitCost(e.target.value)}
                    placeholder="e.g. 18.00"
                    required
                  />
                  <p className="text-xs text-muted-foreground">
                    Updates this variant&apos;s weighted-average cost, which drives COGS in the P&amp;L.
                  </p>
                </div>
              )}
              {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setAdjustTarget(null)} disabled={pending}>
                  Cancel
                </Button>
                <Button data-testid="inventory-adjust-save-button" type="submit" disabled={pending}>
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
        <Label htmlFor="item-option1">Color</Label>
        <Input id="item-option1" value={form.option1} onChange={(e) => setForm({ ...form, option1: e.target.value })} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="item-option2">Size</Label>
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
