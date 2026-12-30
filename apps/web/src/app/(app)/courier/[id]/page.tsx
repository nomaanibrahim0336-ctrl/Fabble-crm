import Link from "next/link";
import { notFound } from "next/navigation";
import { can, COURIER_LABELS, courierTrackingUrl, SHIPMENT_STATUS_LABELS, type Courier, type ShipmentStatus } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getCurrentProfile } from "@/lib/auth";
import { formatPhone } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";

import { ShipmentDetailActions } from "./shipment-detail-actions";

export const metadata = { title: "Shipment" };
export const dynamic = "force-dynamic";

interface TrackingEvent {
  status?: string;
  statusRaw?: string;
  description?: string;
  timestamp?: string;
}

interface ShipmentDetail {
  id: string;
  order_id: string;
  courier: Courier;
  cn_number: string | null;
  label_url: string | null;
  cod_amount: number | string | null;
  weight_grams: number | null;
  pieces: number;
  status: ShipmentStatus | null;
  status_raw: string | null;
  delivered_at: string | null;
  returned_at: string | null;
  cod_settled: boolean;
  cod_settled_at: string | null;
  tracking_history: TrackingEvent[];
  last_polled_at: string | null;
  created_at: string;
  customer_address: string | null;
  customer_phone: string | null;
  customer_city: string | null;
  shipper_name: string | null;
  shipper_phone: string | null;
  shipper_address: string | null;
  shipper_city: string | null;
  orders: {
    order_number: string | null;
    shipping_name: string | null;
    shipping_phone: string | null;
    shipping_address: string | null;
    shipping_city: string | null;
  } | null;
}

const STATUS_BADGE_CLASS: Record<ShipmentStatus, string> = {
  booked: "border-transparent bg-purple-100 text-purple-800",
  picked: "border-transparent bg-indigo-100 text-indigo-800",
  in_transit: "border-transparent bg-sky-100 text-sky-800",
  out_for_delivery: "border-transparent bg-cyan-100 text-cyan-800",
  delivered: "border-transparent bg-green-100 text-green-800",
  failed_attempt: "border-transparent bg-orange-100 text-orange-800",
  return_initiated: "border-transparent bg-orange-100 text-orange-800",
  returned: "border-transparent bg-red-100 text-red-800",
  lost: "border-transparent bg-red-200 text-red-900",
  cancelled: "border-transparent bg-gray-200 text-gray-800",
};

function formatCurrency(value: number | string | null): string {
  if (value === null) return "—";
  const num = typeof value === "string" ? Number(value) : value;
  return Number.isNaN(num) ? "—" : `Rs ${num.toLocaleString("en-PK", { minimumFractionDigits: 0 })}`;
}

function formatDateTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

/** Courier shipment detail (View, spec 6.7): full booking, tracking history and management actions for one shipment. */
export default async function ShipmentDetailPage({ params }: { params: { id: string } }) {
  const auth = await getCurrentProfile();
  if (!auth) return null;

  const supabase = createClient();
  const { data: shipment } = await supabase
    .from("shipments")
    .select(
      "id, order_id, courier, cn_number, label_url, cod_amount, weight_grams, pieces, status, status_raw, delivered_at, returned_at, cod_settled, cod_settled_at, tracking_history, last_polled_at, created_at, customer_address, customer_phone, customer_city, shipper_name, shipper_phone, shipper_address, shipper_city, orders(order_number, shipping_name, shipping_phone, shipping_address, shipping_city)",
    )
    .eq("id", params.id)
    .maybeSingle();
  if (!shipment) notFound();

  const detail = shipment as unknown as ShipmentDetail;
  const order = Array.isArray(detail.orders) ? detail.orders[0] ?? null : detail.orders;
  const history = Array.isArray(detail.tracking_history) ? detail.tracking_history : [];

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Shipment ${detail.cn_number ?? detail.id.slice(0, 8)}`}
        description="Booking details, tracking history and management actions."
        actions={
          <Button asChild variant="outline" size="sm">
            <Link href="/courier">Back to courier</Link>
          </Button>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Booking</CardTitle>
        </CardHeader>
        <CardContent className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
          <div>
            <p className="text-muted-foreground">Order</p>
            <p className="font-medium">
              <Link href={`/orders/${detail.order_id}`} className="hover:underline">
                {order?.order_number ?? detail.order_id.slice(0, 8)}
              </Link>
            </p>
          </div>
          <div>
            <p className="text-muted-foreground">Status</p>
            <p>
              {detail.status ? (
                <Badge className={STATUS_BADGE_CLASS[detail.status]}>{SHIPMENT_STATUS_LABELS[detail.status]}</Badge>
              ) : (
                "—"
              )}
              {detail.status_raw ? (
                <span className="ml-2 text-xs text-muted-foreground">({detail.status_raw})</span>
              ) : null}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground">Courier</p>
            <p className="font-medium">{COURIER_LABELS[detail.courier]}</p>
          </div>
          <div>
            <p className="text-muted-foreground">CN number</p>
            <p className="font-medium">{detail.cn_number ?? "—"}</p>
          </div>
          <div>
            <p className="text-muted-foreground">Consignee</p>
            <p className="font-medium">{order?.shipping_name ?? "—"}</p>
            <p className="text-xs text-muted-foreground">
              {formatPhone(order?.shipping_phone)} {order?.shipping_city ? `· ${order.shipping_city}` : ""}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground">Address</p>
            <p>{order?.shipping_address ?? "—"}</p>
          </div>
          <div>
            <p className="text-muted-foreground">COD amount</p>
            <p className="font-medium">
              {formatCurrency(detail.cod_amount)}{" "}
              {detail.status === "delivered" && (
                <span className="text-xs text-muted-foreground">({detail.cod_settled ? "settled" : "unsettled"})</span>
              )}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground">Weight / pieces</p>
            <p className="font-medium">
              {detail.weight_grams ? `${detail.weight_grams} g` : "—"} · {detail.pieces} pc{detail.pieces === 1 ? "" : "s"}
            </p>
          </div>
          <div>
            <p className="text-muted-foreground">Booked</p>
            <p>{formatDateTime(detail.created_at)}</p>
          </div>
          <div>
            <p className="text-muted-foreground">Last polled</p>
            <p>{formatDateTime(detail.last_polled_at)}</p>
          </div>
          {detail.delivered_at && (
            <div>
              <p className="text-muted-foreground">Delivered</p>
              <p>{formatDateTime(detail.delivered_at)}</p>
            </div>
          )}
          {detail.returned_at && (
            <div>
              <p className="text-muted-foreground">Returned</p>
              <p>{formatDateTime(detail.returned_at)}</p>
            </div>
          )}
          {(detail.customer_address || detail.customer_phone || detail.customer_city) && (
            <div>
              <p className="text-muted-foreground">Customer (override)</p>
              <p>{detail.customer_address ?? "—"}</p>
              <p className="text-xs text-muted-foreground">
                {detail.customer_phone ?? ""} {detail.customer_city ? `· ${detail.customer_city}` : ""}
              </p>
            </div>
          )}
          {(detail.shipper_name || detail.shipper_phone || detail.shipper_address || detail.shipper_city) && (
            <div>
              <p className="text-muted-foreground">Shipper</p>
              <p className="font-medium">{detail.shipper_name ?? "—"}</p>
              <p className="text-xs text-muted-foreground">
                {detail.shipper_phone ?? ""} {detail.shipper_city ? `· ${detail.shipper_city}` : ""}
              </p>
              {detail.shipper_address && <p className="text-xs text-muted-foreground">{detail.shipper_address}</p>}
            </div>
          )}
          {(detail.label_url ||
            (detail.courier === "postex" && detail.cn_number) ||
            (detail.courier === "leopards" && detail.cn_number) ||
            courierTrackingUrl(detail.courier, detail.cn_number)) && (
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              {(detail.label_url ||
                (detail.courier === "postex" && detail.cn_number) ||
                (detail.courier === "leopards" && detail.cn_number)) && (
                <Button asChild size="sm" variant="outline">
                  <a href={`/api/shipments/${detail.id}/label`} target="_blank" rel="noreferrer">
                    Print airway bill
                  </a>
                </Button>
              )}
              {courierTrackingUrl(detail.courier, detail.cn_number) && (
                <Button asChild size="sm" variant="outline">
                  <a href={courierTrackingUrl(detail.courier, detail.cn_number)!} target="_blank" rel="noreferrer">
                    Track on {COURIER_LABELS[detail.courier]} ↗
                  </a>
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Tracking history</CardTitle>
        </CardHeader>
        <CardContent>
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground">No tracking events yet.</p>
          ) : (
            <ol className="space-y-2 text-sm">
              {history
                .slice()
                .reverse()
                .map((event, i) => (
                  <li key={i} className="flex justify-between gap-4 border-b pb-2 last:border-b-0 last:pb-0">
                    <span>
                      <span className="font-medium">{event.statusRaw ?? event.status ?? "—"}</span>
                      {event.description && event.description !== event.statusRaw && (
                        <span className="block text-xs text-muted-foreground">{event.description}</span>
                      )}
                    </span>
                    <span className="text-muted-foreground">{formatDateTime(event.timestamp)}</span>
                  </li>
                ))}
            </ol>
          )}
        </CardContent>
      </Card>

      <ShipmentDetailActions
        shipmentId={detail.id}
        courier={detail.courier}
        cnNumber={detail.cn_number}
        status={detail.status}
        codAmount={detail.cod_amount}
        weightGrams={detail.weight_grams}
        pieces={detail.pieces}
        customerAddress={detail.customer_address}
        customerPhone={detail.customer_phone}
        customerCity={detail.customer_city}
        shipperName={detail.shipper_name}
        shipperPhone={detail.shipper_phone}
        shipperAddress={detail.shipper_address}
        shipperCity={detail.shipper_city}
        canRefresh={can(auth.profile.role, "orders.write")}
        canWrite={can(auth.profile.role, "orders.write")}
        canDelete={can(auth.profile.role, "orders.delete")}
      />
    </div>
  );
}
