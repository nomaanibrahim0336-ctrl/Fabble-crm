"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

export interface VariantOption {
  id: string;
  productTitle: string | null;
  variantLabel: string | null;
  sku: string | null;
  price: number;
  available: number;
}

interface ItemRow {
  key: string;
  variantId: string;
  quantity: string;
  unitPrice: string;
}

function formatCurrency(value: number): string {
  return `Rs ${value.toLocaleString("en-PK", { minimumFractionDigits: 0 })}`;
}

function variantDisplay(variant: VariantOption): string {
  const label = [variant.productTitle, variant.variantLabel].filter(Boolean).join(" — ");
  const name = label || variant.sku || "Item";
  return `${name} · ${formatCurrency(variant.price)} · ${variant.available} in stock`;
}

let rowKey = 0;
function nextKey(): string {
  rowKey += 1;
  return `edit-row-${rowKey}`;
}

export function EditOrderForm({
  orderId,
  variants,
  initialItems,
  initialShippingName,
  initialShippingPhone,
  initialShippingAddress,
  initialShippingCity,
  initialNotes,
  initialShippingFee,
  initialDiscount,
}: {
  orderId: string;
  variants: VariantOption[];
  initialItems: { variantId: string; quantity: string; unitPrice: string }[];
  initialShippingName: string | null;
  initialShippingPhone: string | null;
  initialShippingAddress: string | null;
  initialShippingCity: string | null;
  initialNotes: string | null;
  initialShippingFee: number;
  initialDiscount: number;
}) {
  const router = useRouter();

  const [shippingName, setShippingName] = React.useState(initialShippingName ?? "");
  const [shippingPhone, setShippingPhone] = React.useState(initialShippingPhone ?? "");
  const [shippingAddress, setShippingAddress] = React.useState(initialShippingAddress ?? "");
  const [shippingCity, setShippingCity] = React.useState(initialShippingCity ?? "");
  const [notes, setNotes] = React.useState(initialNotes ?? "");
  const [shippingFee, setShippingFee] = React.useState(String(initialShippingFee));
  const [discount, setDiscount] = React.useState(String(initialDiscount));
  const [items, setItems] = React.useState<ItemRow[]>(
    initialItems.length > 0
      ? initialItems.map((i) => ({ key: nextKey(), variantId: i.variantId, quantity: i.quantity, unitPrice: i.unitPrice }))
      : [{ key: nextKey(), variantId: "", quantity: "1", unitPrice: "" }],
  );

  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  const variantById = React.useMemo(() => new Map(variants.map((v) => [v.id, v])), [variants]);

  const subtotal = items.reduce((sum, item) => {
    const variant = variantById.get(item.variantId);
    const qty = Number(item.quantity);
    const price = item.unitPrice !== "" ? Number(item.unitPrice) : variant?.price;
    if (!variant || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price)) return sum;
    return sum + (price as number) * qty;
  }, 0);
  const total = subtotal + (Number(shippingFee) || 0) - (Number(discount) || 0);

  function addItem() {
    setItems((prev) => [...prev, { key: nextKey(), variantId: "", quantity: "1", unitPrice: "" }]);
  }

  function removeItem(key: string) {
    setItems((prev) => (prev.length > 1 ? prev.filter((i) => i.key !== key) : prev));
  }

  function updateItem(key: string, patch: Partial<ItemRow>) {
    setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  }

  async function submit() {
    setError(null);

    const normalizedItems = items
      .filter((i) => i.variantId)
      .map((i) => ({
        variant_id: i.variantId,
        quantity: Number(i.quantity),
        unit_price: i.unitPrice !== "" ? Number(i.unitPrice) : undefined,
      }));

    if (normalizedItems.length === 0) {
      setError("Add at least one item.");
      return;
    }
    for (const item of normalizedItems) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        setError("Quantities must be positive whole numbers.");
        return;
      }
      if (item.unit_price !== undefined && (!Number.isFinite(item.unit_price) || item.unit_price < 0)) {
        setError("Prices must be non-negative numbers.");
        return;
      }
    }

    setSubmitting(true);
    try {
      const response = await fetch(`/api/orders/${orderId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shipping_name: shippingName.trim() || null,
          shipping_phone: shippingPhone.trim() || null,
          shipping_address: shippingAddress.trim() || null,
          shipping_city: shippingCity.trim() || null,
          internal_notes: notes.trim() || null,
          shipping_fee: Number(shippingFee) || 0,
          discount: Number(discount) || 0,
          items: normalizedItems,
        }),
      });

      if (response.ok) {
        toast.success("Order updated.");
        router.push(`/orders/${orderId}`);
        return;
      }

      const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
      setError(payload?.error?.message ?? `Request failed (${response.status}).`);
    } catch {
      setError("Network error — please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Shipping</CardTitle>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="edit-order-name">Name</Label>
              <Input id="edit-order-name" value={shippingName} onChange={(e) => setShippingName(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-order-phone">Phone</Label>
              <Input id="edit-order-phone" value={shippingPhone} onChange={(e) => setShippingPhone(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-order-city">City</Label>
              <Input id="edit-order-city" value={shippingCity} onChange={(e) => setShippingCity(e.target.value)} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="edit-order-address">Address</Label>
              <Textarea id="edit-order-address" value={shippingAddress} onChange={(e) => setShippingAddress(e.target.value)} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Items</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {items.map((item) => {
              const variant = variantById.get(item.variantId);
              const qty = Number(item.quantity) || 0;
              const price = item.unitPrice !== "" ? Number(item.unitPrice) : variant?.price ?? 0;
              return (
                <div key={item.key} className="flex items-end gap-2">
                  <div className="flex-1 space-y-2">
                    <Label>Variant</Label>
                    <Select
                      value={item.variantId}
                      onChange={(e) => {
                        const nextVariant = variantById.get(e.target.value);
                        updateItem(item.key, {
                          variantId: e.target.value,
                          unitPrice: nextVariant ? String(nextVariant.price) : "",
                        });
                      }}
                    >
                      <option value="">Select a product…</option>
                      {variants.map((v) => (
                        <option key={v.id} value={v.id}>
                          {variantDisplay(v)}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="w-24 space-y-2">
                    <Label>Qty</Label>
                    <Input
                      type="number"
                      min="1"
                      step="1"
                      value={item.quantity}
                      onChange={(e) => updateItem(item.key, { quantity: e.target.value })}
                    />
                  </div>
                  <div className="w-28 space-y-2">
                    <Label>Price</Label>
                    <Input
                      type="number"
                      min="0"
                      step="0.01"
                      value={item.unitPrice}
                      placeholder={variant ? String(variant.price) : "0"}
                      onChange={(e) => updateItem(item.key, { unitPrice: e.target.value })}
                    />
                  </div>
                  <div className="w-28 pb-2 text-right text-sm text-muted-foreground">
                    {variant ? formatCurrency(price * qty) : "—"}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={items.length <= 1}
                    onClick={() => removeItem(item.key)}
                  >
                    Remove
                  </Button>
                </div>
              );
            })}
            <Button type="button" variant="outline" size="sm" onClick={addItem}>
              Add item
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Notes</CardTitle>
          </CardHeader>
          <CardContent>
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Internal notes (not shown to the customer)"
            />
          </CardContent>
        </Card>
      </div>

      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Pricing</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-order-shipping-fee">Shipping fee</Label>
                <Input
                  id="edit-order-shipping-fee"
                  type="number"
                  min="0"
                  value={shippingFee}
                  onChange={(e) => setShippingFee(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-order-discount">Discount</Label>
                <Input
                  id="edit-order-discount"
                  type="number"
                  min="0"
                  value={discount}
                  onChange={(e) => setDiscount(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1 border-t pt-3 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Subtotal</span>
                <span>{formatCurrency(subtotal)}</span>
              </div>
              <div className="flex justify-between font-medium">
                <span>Total</span>
                <span>{formatCurrency(total)}</span>
              </div>
            </div>

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}

            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="w-full"
                disabled={submitting}
                onClick={() => router.push(`/orders/${orderId}`)}
              >
                Cancel
              </Button>
              <Button type="button" className="w-full" disabled={submitting} onClick={submit}>
                {submitting ? "Saving…" : "Save changes"}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
