"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  COURIER_LABELS,
  courierTrackingUrl,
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
  cancelled: "border-transparent bg-gray-200 text-gray-800",
};

function formatCurrency(value: number | string | null): string {
  if (value === null) return "—";
  const num = typeof value === "string" ? Number(value) : value;
  return Number.isNaN(num) ? "—" : `Rs ${num.toLocaleString("en-PK", { minimumFractionDigits: 0 })}`;
}

interface PanelEntry {
  loading: boolean;
  error: string | null;
  rows: { label: string; value: string }[] | null;
}

export function ShipmentCard({ shipments, canRefresh }: { shipments: ShipmentSummary[]; canRefresh: boolean }) {
  const router = useRouter();
  const [pendingId, setPendingId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [openPanel, setOpenPanel] = React.useState<{ shipmentId: string; kind: "pod" | "activity" | "advice-history" } | null>(
    null,
  );
  const [panels, setPanels] = React.useState<Record<string, PanelEntry>>({});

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
      toast.success("Tracking refreshed.");
      router.refresh();
    } catch {
      setError("Network error — please try again.");
    } finally {
      setPendingId(null);
    }
  }

  async function togglePanel(shipmentId: string, kind: "pod" | "activity" | "advice-history") {
    const key = `${shipmentId}:${kind}`;
    if (openPanel?.shipmentId === shipmentId && openPanel.kind === kind) {
      setOpenPanel(null);
      return;
    }
    setOpenPanel({ shipmentId, kind });
    if (panels[key]) return;

    setPanels((prev) => ({ ...prev, [key]: { loading: true, error: null, rows: null } }));
    try {
      const response = await fetch(`/api/shipments/${shipmentId}/${kind}`);
      const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      if (!response.ok) {
        const message = (payload?.error as { message?: string } | undefined)?.message ?? `Request failed (${response.status}).`;
        setPanels((prev) => ({ ...prev, [key]: { loading: false, error: message, rows: null } }));
        return;
      }
      const rows: { label: string; value: string }[] =
        kind === "pod"
          ? Object.entries((payload?.pod as Record<string, unknown>) ?? {}).map(([label, value]) => ({
              label,
              value: String(value ?? "—"),
            }))
          : kind === "advice-history"
            ? ((payload?.entries as Record<string, unknown>[]) ?? []).map((entry, i) => ({
                label: `Remark ${i + 1}`,
                value: `${entry.remarks ?? ""} — ${entry.username ?? ""} (${entry.remarksDate ?? ""})`,
              }))
            : ((payload?.entries as Record<string, unknown>[]) ?? []).map((entry, i) => ({
                label: `Entry ${i + 1}`,
                value: `${entry.status ?? ""} — ${entry.shipperRemarks || entry.reason || ""} (${entry.courDate ?? ""})`,
              }));
      setPanels((prev) => ({ ...prev, [key]: { loading: false, error: null, rows } }));
    } catch {
      setPanels((prev) => ({ ...prev, [key]: { loading: false, error: "Network error — please try again.", rows: null } }));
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
              {(shipment.label_url ||
                (shipment.courier === "postex" && shipment.cn_number) ||
                (shipment.courier === "leopards" && shipment.cn_number)) && (
                <Button asChild size="sm" variant="outline">
                  <a href={`/api/shipments/${shipment.id}/label`} target="_blank" rel="noreferrer">
                    Print airway bill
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
              {courierTrackingUrl(shipment.courier, shipment.cn_number) && (
                <Button asChild size="sm" variant="outline">
                  <a href={courierTrackingUrl(shipment.courier, shipment.cn_number)!} target="_blank" rel="noreferrer">
                    Track on {COURIER_LABELS[shipment.courier]} ↗
                  </a>
                </Button>
              )}
              {shipment.courier === "leopards" && shipment.cn_number && (
                <>
                  <Button size="sm" variant="outline" onClick={() => togglePanel(shipment.id, "activity")}>
                    Activity log
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => togglePanel(shipment.id, "pod")}>
                    Proof of delivery
                  </Button>
                </>
              )}
              {shipment.courier === "postex" && shipment.cn_number && (
                <Button size="sm" variant="outline" onClick={() => togglePanel(shipment.id, "advice-history")}>
                  Advice history
                </Button>
              )}
            </div>
            {openPanel?.shipmentId === shipment.id &&
              (() => {
                const entry = panels[`${shipment.id}:${openPanel.kind}`];
                return (
                  <div className="rounded-md border p-3 text-xs sm:col-span-2">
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
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
