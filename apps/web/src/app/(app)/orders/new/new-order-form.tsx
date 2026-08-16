"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  ORDER_CHANNEL_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  type CodRiskScore,
  type OrderChannel,
  type PaymentMethod,
} from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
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
}

interface FoundCustomer {
  id: string;
  full_name: string | null;
  phone: string | null;
  city: string | null;
  cod_risk_score: CodRiskScore | null;
}

const MANUAL_ORDER_CHANNELS: OrderChannel[] = ["instagram_dm", "whatsapp", "manual"];

const RISK_BADGE_CLASS: Record<CodRiskScore, string> = {
  low: "border-transparent bg-emerald-100 text-emerald-800",
  medium: "border-transparent bg-amber-100 text-amber-800",
  high: "border-transparent bg-red-100 text-red-800",
  blocked: "border-transparent bg-red-200 text-red-900",
};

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
  return `row-${rowKey}`;
}

export function NewOrderForm({ variants }: { variants: VariantOption[] }) {
  const router = useRouter();

  const [phone, setPhone] = React.useState("");
  const [lookingUp, setLookingUp] = React.useState(false);
  const [foundCustomer, setFoundCustomer] = React.useState<FoundCustomer | null>(null);
  const [lookupDone, setLookupDone] = React.useState(false);

  const [fullName, setFullName] = React.useState("");
  const [city, setCity] = React.useState("");
  const [address, setAddress] = React.useState("");
  const [channel, setChannel] = React.useState<OrderChannel>("instagram_dm");
  const [paymentMethod, setPaymentMethod] = React.useState<PaymentMethod>("cod");
  const [shippingFee, setShippingFee] = React.useState("0");
  const [discount, setDiscount] = React.useState("0");
  const [notes, setNotes] = React.useState("");
  const [items, setItems] = React.useState<ItemRow[]>([{ key: nextKey(), variantId: "", quantity: "1" }]);

  const [error, setError] = React.useState<string | null>(null);
  const [blockedWarning, setBlockedWarning] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  const variantById = React.useMemo(() => new Map(variants.map((v) => [v.id, v])), [variants]);

  const subtotal = items.reduce((sum, item) => {
    const variant = variantById.get(item.variantId);
    const qty = Number(item.quantity);
    if (!variant || !Number.isFinite(qty) || qty <= 0) return sum;
    return sum + variant.price * qty;
  }, 0);
  const total = subtotal + (Number(shippingFee) || 0) - (Number(discount) || 0);

  async function lookupPhone() {
    if (!phone.trim()) return;
    setLookingUp(true);
    setFoundCustomer(null);
    setLookupDone(false);
    try {
      const response = await fetch(`/api/customers?q=${encodeURIComponent(phone.trim())}&pageSize=1`);
      const payload = (await response.json().catch(() => null)) as { customers?: FoundCustomer[] } | null;
      const customer = payload?.customers?.[0] ?? null;
      setFoundCustomer(customer);
      if (customer) {
        setFullName((prev) => prev || customer.full_name || "");
        setCity((prev) => prev || customer.city || "");
      }
    } catch {
      // Lookup is a convenience; ignore failures and let the user fill the form manually.
    } finally {
      setLookingUp(false);
      setLookupDone(true);
    }
  }

  function addItem() {
    setItems((prev) => [...prev, { key: nextKey(), variantId: "", quantity: "1" }]);
  }

  function removeItem(key: string) {
    setItems((prev) => (prev.length > 1 ? prev.filter((i) => i.key !== key) : prev));
  }

  function updateItem(key: string, patch: Partial<ItemRow>) {
    setItems((prev) => prev.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  }

  async function submit(overrideBlocked: boolean) {
    setError(null);
    setBlockedWarning(null);

    const normalizedItems = items
      .filter((i) => i.variantId)
      .map((i) => ({ variant_id: i.variantId, quantity: Number(i.quantity) }));

    if (!phone.trim()) {
      setError("Phone number is required.");
      return;
    }
    if (normalizedItems.length === 0) {
      setError("Add at least one item.");
      return;
    }
    for (const item of normalizedItems) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        setError("Quantities must be positive whole numbers.");
        return;
      }
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone: phone.trim(),
          full_name: fullName.trim() || undefined,
          city: city.trim() || undefined,
          address: address.trim() || undefined,
          channel,
          payment_method: paymentMethod,
          shipping_fee: Number(shippingFee) || 0,
          discount: Number(discount) || 0,
          internal_notes: notes.trim() || undefined,
          items: normalizedItems,
          override_blocked: overrideBlocked || undefined,
        }),
      });

      if (response.ok) {
        const payload = (await response.json()) as { order: { id: string } };
        toast.success("Order created.");
        router.push(`/orders/${payload.order.id}`);
        return;
      }

      const payload = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      if (payload?.error?.code === "BLOCKED_CUSTOMER") {
        setBlockedWarning(payload.error.message ?? "This customer is flagged as a blocked COD risk.");
        return;
      }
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
            <CardTitle className="text-lg">Customer</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-end gap-2">
              <div className="flex-1 space-y-2">
                <Label htmlFor="new-order-phone">Phone</Label>
                <Input
                  id="new-order-phone"
                  value={phone}
                  onChange={(e) => {
                    setPhone(e.target.value);
                    setFoundCustomer(null);
                    setLookupDone(false);
                  }}
                  placeholder="03XX XXXXXXX"
                  required
                />
              </div>
              <Button type="button" variant="outline" disabled={lookingUp || !phone.trim()} onClick={lookupPhone}>
                {lookingUp ? "Looking up…" : "Look up"}
              </Button>
            </div>

            {lookupDone && (
              <div className="rounded-md border bg-muted/40 p-3 text-sm">
                {foundCustomer ? (
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-medium">{foundCustomer.full_name ?? "Existing customer"}</p>
                      <p className="text-muted-foreground">{foundCustomer.city ?? "—"}</p>
                    </div>
                    {foundCustomer.cod_risk_score && (
                      <Badge className={RISK_BADGE_CLASS[foundCustomer.cod_risk_score]}>
                        {foundCustomer.cod_risk_score}
                      </Badge>
                    )}
                  </div>
                ) : (
                  <p className="text-muted-foreground">No existing customer — a new one will be created.</p>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="new-order-name">Name</Label>
                <Input id="new-order-name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="new-order-city">City</Label>
                <Input id="new-order-city" value={city} onChange={(e) => setCity(e.target.value)} />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="new-order-address">Address</Label>
                <Textarea id="new-order-address" value={address} onChange={(e) => setAddress(e.target.value)} />
              </div>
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
              return (
                <div key={item.key} className="flex items-end gap-2">
                  <div className="flex-1 space-y-2">
                    <Label>Variant</Label>
                    <Select value={item.variantId} onChange={(e) => updateItem(item.key, { variantId: e.target.value })}>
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
                  <div className="w-28 pb-2 text-right text-sm text-muted-foreground">
                    {variant ? formatCurrency(variant.price * qty) : "—"}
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
            <CardTitle className="text-lg">Order details</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="new-order-channel">Channel</Label>
              <Select id="new-order-channel" value={channel} onChange={(e) => setChannel(e.target.value as OrderChannel)}>
                {MANUAL_ORDER_CHANNELS.map((c) => (
                  <option key={c} value={c}>
                    {ORDER_CHANNEL_LABELS[c]}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="new-order-payment">Payment method</Label>
              <Select
                id="new-order-payment"
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
              >
                {PAYMENT_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {PAYMENT_METHOD_LABELS[m]}
                  </option>
                ))}
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="new-order-shipping">Shipping fee</Label>
                <Input
                  id="new-order-shipping"
                  type="number"
                  min="0"
                  value={shippingFee}
                  onChange={(e) => setShippingFee(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="new-order-discount">Discount</Label>
                <Input
                  id="new-order-discount"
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

            {blockedWarning && (
              <div className="space-y-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm">
                <p className="text-destructive">{blockedWarning}</p>
                <Button type="button" variant="destructive" size="sm" disabled={submitting} onClick={() => submit(true)}>
                  {submitting ? "Creating…" : "Create anyway"}
                </Button>
              </div>
            )}

            <Button type="button" className="w-full" disabled={submitting} onClick={() => submit(false)}>
              {submitting ? "Creating…" : "Create order"}
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
