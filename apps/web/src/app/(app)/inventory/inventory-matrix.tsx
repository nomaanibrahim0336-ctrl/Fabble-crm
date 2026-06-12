"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  INVENTORY_MOVEMENT_REASON_LABELS,
  INVENTORY_MOVEMENT_REASONS,
  type InventoryMovementReason,
} from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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

export interface ProductRow {
  id: string;
  title: string | null;
  image_url: string | null;
}

export interface VariantRow {
  id: string;
  product_id: string | null;
  sku: string | null;
  option1: string | null;
  option2: string | null;
}

export interface InventoryLevelRow {
  variant_id: string;
  location_id: string;
  available: number;
  committed: number;
  reorder_point: number | null;
}

const DEFAULT_REORDER_POINT = 10;

async function postJson(
  url: string,
  body: unknown,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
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

function variantLabel(variant: VariantRow): string {
  const parts = [variant.option1, variant.option2].filter(Boolean);
  return parts.length > 0 ? parts.join(" / ") : variant.sku ?? "Default";
}

export function InventoryMatrix({
  locations,
  products,
  variants,
  levels,
  canAdjust,
}: {
  locations: LocationRow[];
  products: ProductRow[];
  variants: VariantRow[];
  levels: InventoryLevelRow[];
  canAdjust: boolean;
}) {
  const router = useRouter();

  const levelByKey = React.useMemo(() => {
    const map = new Map<string, InventoryLevelRow>();
    for (const level of levels) {
      map.set(`${level.variant_id}:${level.location_id}`, level);
    }
    return map;
  }, [levels]);

  const variantsByProduct = React.useMemo(() => {
    const map = new Map<string, VariantRow[]>();
    for (const variant of variants) {
      const key = variant.product_id ?? "unassigned";
      const list = map.get(key) ?? [];
      list.push(variant);
      map.set(key, list);
    }
    return map;
  }, [variants]);

  const lowStock = React.useMemo(() => {
    const rows: { variant: VariantRow; location: LocationRow; level: InventoryLevelRow }[] = [];
    for (const level of levels) {
      const threshold = level.reorder_point ?? DEFAULT_REORDER_POINT;
      if (level.available <= threshold) {
        const variant = variants.find((v) => v.id === level.variant_id);
        const location = locations.find((l) => l.id === level.location_id);
        if (variant && location) rows.push({ variant, location, level });
      }
    }
    return rows;
  }, [levels, variants, locations]);

  const [adjustTarget, setAdjustTarget] = React.useState<{
    variant: VariantRow;
    productTitle: string | null;
  } | null>(null);
  const [locationId, setLocationId] = React.useState("");
  const [delta, setDelta] = React.useState("");
  const [reason, setReason] = React.useState<InventoryMovementReason>("correction");
  const [submitting, setSubmitting] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  function openAdjust(variant: VariantRow, productTitle: string | null) {
    setAdjustTarget({ variant, productTitle });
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
    setSubmitting(true);
    setFormError(null);
    const result = await postJson("/api/inventory/adjust", {
      variant_id: adjustTarget.variant.id,
      location_id: locationId,
      delta: deltaValue,
      reason,
    });
    setSubmitting(false);
    if (!result.ok) {
      setFormError(result.error ?? "Something went wrong.");
      return;
    }
    setAdjustTarget(null);
    router.refresh();
  }

  return (
    <div className="space-y-6">
      {lowStock.length > 0 && (
        <Card className="border-amber-200 bg-amber-50">
          <CardHeader>
            <CardTitle className="text-lg text-amber-900">
              Low stock ({lowStock.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm text-amber-900">
              {lowStock.map(({ variant, location, level }) => (
                <li key={`${variant.id}:${location.id}`}>
                  <Link href={`/inventory/${variant.id}`} className="font-medium hover:underline">
                    {variantLabel(variant)}
                  </Link>{" "}
                  at {location.name}: {level.available} available
                  (reorder point {level.reorder_point ?? DEFAULT_REORDER_POINT})
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {products.length === 0 ? (
        <p className="text-sm text-muted-foreground">No products synced yet.</p>
      ) : (
        products.map((product) => {
          const productVariants = variantsByProduct.get(product.id) ?? [];
          if (productVariants.length === 0) return null;
          return (
            <Card key={product.id}>
              <CardHeader>
                <CardTitle className="text-lg">{product.title ?? "Untitled product"}</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Variant</TableHead>
                        <TableHead>SKU</TableHead>
                        {locations.map((location) => (
                          <TableHead key={location.id} className="text-right">
                            {location.name}
                          </TableHead>
                        ))}
                        {canAdjust && <TableHead className="text-right">Actions</TableHead>}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {productVariants.map((variant) => (
                        <TableRow key={variant.id}>
                          <TableCell className="font-medium">
                            <Link href={`/inventory/${variant.id}`} className="hover:underline">
                              {variantLabel(variant)}
                            </Link>
                          </TableCell>
                          <TableCell className="text-muted-foreground">{variant.sku ?? "—"}</TableCell>
                          {locations.map((location) => {
                            const level = levelByKey.get(`${variant.id}:${location.id}`);
                            const threshold = level?.reorder_point ?? DEFAULT_REORDER_POINT;
                            const low = (level?.available ?? 0) <= threshold;
                            return (
                              <TableCell key={location.id} className="text-right">
                                <span className={low ? "font-semibold text-amber-700" : ""}>
                                  {level?.available ?? 0}
                                </span>
                                <span className="text-muted-foreground">
                                  {" "}
                                  / {level?.committed ?? 0} committed
                                </span>
                              </TableCell>
                            );
                          })}
                          {canAdjust && (
                            <TableCell className="text-right">
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => openAdjust(variant, product.title)}
                              >
                                Adjust
                              </Button>
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          );
        })
      )}

      <Dialog open={adjustTarget !== null} onOpenChange={(open) => !open && setAdjustTarget(null)}>
        {adjustTarget && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Adjust stock</DialogTitle>
              <DialogDescription>
                {adjustTarget.productTitle ? `${adjustTarget.productTitle} — ` : ""}
                {variantLabel(adjustTarget.variant)}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submitAdjust} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="adjust-location">Location</Label>
                <Select
                  id="adjust-location"
                  value={locationId}
                  onChange={(e) => setLocationId(e.target.value)}
                  required
                >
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
                <Select
                  id="adjust-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value as InventoryMovementReason)}
                  required
                >
                  {INVENTORY_MOVEMENT_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {INVENTORY_MOVEMENT_REASON_LABELS[r]}
                    </option>
                  ))}
                </Select>
              </div>
              {formError && (
                <p role="alert" className="text-sm text-destructive">
                  {formError}
                </p>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setAdjustTarget(null)} disabled={submitting}>
                  Cancel
                </Button>
                <Button type="submit" disabled={submitting}>
                  {submitting ? "Saving…" : "Save"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}
