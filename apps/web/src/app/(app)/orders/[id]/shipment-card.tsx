"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  COURIER_LABELS,
  SHIPMENT_STATUS_LABELS,
  type Courier,
  type ShipmentStatus,
} from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export interface ShipmentSummary {
  id: string;
  courier: Courier;
  cn_number: string | null;
  label_url: string | null;
  status: ShipmentStatus | null;
  status_raw: string | null;
  cod_amount: number | string | null;
  cod_settled: boolean;
  delivered_at: string | null;
  created_at: string;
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
};

function formatCurrency(value: number | string | null): string {
  if (value === null) return "—";
  const num = typeof value === "string" ? Number(value) : value;
  return Number.isNaN(num) ? "—" : `Rs ${num.toLocaleString("en-PK", { minimumFractionDigits: 0 })}`;
}

export function ShipmentCard({ shipments, canRefresh }: { shipments: ShipmentSummary[]; canRefresh: boolean }) {
  const router = useRouter();
  const [pendingId, setPendingId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  if (shipments.length === 0) return null;

  async function refreshTracking(shipmentId: string) {
    setError(null);
    setPendingId(shipmentId);
    try {
      const response = await fetch(`/api/shipments/${shipmentId}/track`, { method: "POST" });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(payload?.error?.message ?? `Request failed (${response.status}).`);
        return;
      }
      router.refresh();
    } catch {
      setError("Network error — please try again.");
    } finally {
      setPendingId(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Shipment</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {shipments.map((shipment) => (
          <div key={shipment.id} className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
            <div>
              <p className="text-muted-foreground">Courier</p>
              <p className="font-medium">{COURIER_LABELS[shipment.courier]}</p>
            </div>
            <div>
              <p className="text-muted-foreground">Status</p>
              <p>
                {shipment.status ? (
                  <Badge className={STATUS_BADGE_CLASS[shipment.status]}>
                    {SHIPMENT_STATUS_LABELS[shipment.status]}
                  </Badge>
                ) : (
                  "—"
                )}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">CN number</p>
              <p className="font-medium">{shipment.cn_number ?? "—"}</p>
            </div>
            <div>
              <p className="text-muted-foreground">COD amount</p>
              <p className="font-medium">
                {formatCurrency(shipment.cod_amount)}{" "}
                {shipment.status === "delivered" && (
                  <span className="text-xs text-muted-foreground">
                    ({shipment.cod_settled ? "settled" : "unsettled"})
                  </span>
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
              {shipment.label_url && (
                <Button asChild size="sm" variant="outline">
                  <a href={shipment.label_url} target="_blank" rel="noreferrer">
                    Print label
                  </a>
                </Button>
              )}
              {canRefresh && shipment.cn_number && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pendingId === shipment.id}
                  onClick={() => refreshTracking(shipment.id)}
                >
                  {pendingId === shipment.id ? "Refreshing…" : "Refresh tracking"}
                </Button>
              )}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
