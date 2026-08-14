import { notFound } from "next/navigation";
import {
  can,
  ORDER_CHANNEL_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  type OrderChannel,
  type OrderStatus,
  type PaymentMethod,
} from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getCurrentProfile } from "@/lib/auth";
import { formatPhone } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

import { OrderActions } from "./order-actions";
import { OrderTimeline, type TimelineEvent } from "./order-timeline";
import { SendWhatsAppButton } from "./send-whatsapp-button";
import { ShipmentCard, type ShipmentSummary } from "./shipment-card";

export const metadata = { title: "Order detail" };
export const dynamic = "force-dynamic";

const RISK_BADGE_CLASS: Record<string, string> = {
  low: "border-transparent bg-emerald-100 text-emerald-800",
  medium: "border-transparent bg-amber-100 text-amber-800",
  high: "border-transparent bg-red-100 text-red-800",
  blocked: "border-transparent bg-red-200 text-red-900",
};

function formatCurrency(value: number | string | null): string {
  if (value === null) return "—";
  const num = typeof value === "string" ? Number(value) : value;
  return Number.isNaN(num) ? "—" : `Rs ${num.toLocaleString("en-PK", { minimumFractionDigits: 0 })}`;
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

export default async function OrderDetailPage({ params }: { params: { id: string } }) {
  const auth = await getCurrentProfile();
  if (!auth) return null;

  const supabase = createClient();
  const { data: order } = await supabase
    .from("orders")
    .select("*")
    .eq("id", params.id)
    .maybeSingle();

  if (!order) notFound();

  const [{ data: items }, { data: timeline }, { data: shipments }] = await Promise.all([
    supabase
      .from("order_items")
      .select("id, title, sku, quantity, unit_price, total")
      .eq("order_id", order.id)
      .order("created_at", { ascending: true }),
    supabase
      .from("order_timeline")
      .select("id, event, detail, actor, created_at")
      .eq("order_id", order.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("shipments")
      .select("id, courier, cn_number, label_url, status, status_raw, cod_amount, cod_settled, delivered_at, created_at")
      .eq("order_id", order.id)
      .order("created_at", { ascending: false }),
  ]);

  let customer = null;
  if (order.customer_id) {
    const { data } = await supabase
      .from("customers")
      .select("id, full_name, phone, city, cod_risk_score, total_orders, total_returned")
      .eq("id", order.customer_id)
      .maybeSingle();
    customer = data;
  }

  // Timeline actors are stored as opaque `user:<uuid>` tags. Resolve just the
  // ids this order's timeline actually references so the UI can say who did
  // something instead of printing a raw UUID at them.
  const actorIds = [
    ...new Set(
      (timeline ?? [])
        .map((row) => (typeof row.actor === "string" && row.actor.startsWith("user:") ? row.actor.slice(5) : null))
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const actorNames = new Map<string, string>();
  if (actorIds.length > 0) {
    const { data: actorProfiles } = await supabase
      .from("profiles")
      .select("id, full_name")
      .in("id", actorIds)
      .returns<{ id: string; full_name: string | null }[]>();
    for (const profile of actorProfiles ?? []) {
      if (profile.full_name) actorNames.set(profile.id, profile.full_name);
    }
  }

  const canWrite = can(auth.profile.role, "orders.write");
  const canDelete = can(auth.profile.role, "orders.delete");
  const canRefund = can(auth.profile.role, "accounting.edit");
  const canSendWhatsApp = can(auth.profile.role, "inbox.send");

  return (
    <div className="space-y-6">
      <PageHeader
        title={order.order_number ?? `Order ${order.id.slice(0, 8)}`}
        description={`Placed ${formatDate(order.created_at)} via ${
          order.channel ? ORDER_CHANNEL_LABELS[order.channel as OrderChannel] : "unknown channel"
        }`}
      />

      {order.deleted_at && (
        <div className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
          This order was deleted on {formatDate(order.deleted_at)}. It's hidden from the orders list but kept for
          records.
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <CardTitle className="text-lg">Order</CardTitle>
              <Badge>{ORDER_STATUS_LABELS[order.status as OrderStatus]}</Badge>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
                <div>
                  <p className="text-muted-foreground">Payment method</p>
                  <p className="font-medium">
                    {order.payment_method
                      ? PAYMENT_METHOD_LABELS[order.payment_method as PaymentMethod]
                      : "—"}
                  </p>
                </div>
                <div>
                  <p className="text-muted-foreground">Payment status</p>
                  <p className="font-medium capitalize">{order.payment_status}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Subtotal</p>
                  <p className="font-medium">{formatCurrency(order.subtotal)}</p>
                </div>
                <div>
                  <p className="text-muted-foreground">Total</p>
                  <p className="font-medium">{formatCurrency(order.total)}</p>
                </div>
                {Number(order.refund_amount ?? 0) > 0 && (
                  <div>
                    <p className="text-muted-foreground">Refunded</p>
                    <p className="font-medium text-destructive">
                      −{formatCurrency(order.refund_amount)}
                    </p>
                  </div>
                )}
              </div>

              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Item</TableHead>
                      <TableHead>SKU</TableHead>
                      <TableHead className="text-right">Qty</TableHead>
                      <TableHead className="text-right">Unit price</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {(items ?? []).length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5} className="text-center text-sm text-muted-foreground">
                          No items.
                        </TableCell>
                      </TableRow>
                    ) : (
                      (items ?? []).map((item) => (
                        <TableRow key={item.id}>
                          <TableCell>{item.title ?? "—"}</TableCell>
                          <TableCell className="text-muted-foreground">{item.sku ?? "—"}</TableCell>
                          <TableCell className="text-right">{item.quantity}</TableCell>
                          <TableCell className="text-right">{formatCurrency(item.unit_price)}</TableCell>
                          <TableCell className="text-right">{formatCurrency(item.total)}</TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </div>

              {order.internal_notes && (
                <div className="rounded-md border bg-muted/40 p-3 text-sm">
                  <p className="font-medium text-muted-foreground">Internal notes</p>
                  <p className="whitespace-pre-wrap">{order.internal_notes}</p>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Shipping</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
              <div>
                <p className="text-muted-foreground">Name</p>
                <p className="font-medium">{order.shipping_name ?? "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">Phone</p>
                <p className="font-medium">{formatPhone(order.shipping_phone)}</p>
              </div>
              <div className="sm:col-span-2">
                <p className="text-muted-foreground">Address</p>
                <p className="font-medium">{order.shipping_address ?? "—"}</p>
              </div>
              <div>
                <p className="text-muted-foreground">City</p>
                <p className="font-medium">{order.shipping_city ?? "—"}</p>
              </div>
            </CardContent>
          </Card>

          <ShipmentCard shipments={(shipments ?? []) as ShipmentSummary[]} canRefresh={canWrite} />

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Timeline</CardTitle>
            </CardHeader>
            <CardContent>
              <OrderTimeline events={(timeline ?? []) as TimelineEvent[]} actorNames={actorNames} />
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6">
          {(canWrite || canDelete) && !order.deleted_at && (
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">Actions</CardTitle>
              </CardHeader>
              <CardContent>
                <OrderActions
                  orderId={order.id}
                  status={order.status as OrderStatus}
                  shippingCity={order.shipping_city}
                  canDelete={canDelete}
                  canRefund={canRefund}
                  orderSubtotal={order.subtotal}
                  orderDiscount={order.discount}
                  currentRefund={order.refund_amount}
                />
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Customer</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {customer ? (
                <>
                  <p className="font-medium">{customer.full_name ?? "—"}</p>
                  <p className="text-muted-foreground">{formatPhone(customer.phone)}</p>
                  <p className="text-muted-foreground">{customer.city ?? "—"}</p>
                  <div className="flex items-center gap-2 pt-1">
                    <span className="text-muted-foreground">COD risk:</span>
                    <Badge className={RISK_BADGE_CLASS[customer.cod_risk_score ?? "low"]}>
                      {customer.cod_risk_score ?? "low"}
                    </Badge>
                  </div>
                  <p className="text-muted-foreground">
                    {customer.total_orders} orders · {customer.total_returned} returned
                  </p>
                  {canSendWhatsApp ? (
                    <div className="pt-2">
                      <SendWhatsAppButton customerId={customer.id} phone={customer.phone} />
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="text-muted-foreground">No customer linked.</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
