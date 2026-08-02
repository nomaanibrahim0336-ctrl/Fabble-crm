"use client";

import { useCallback, useEffect, useState } from "react";
import {
  INVENTORY_POOL_ACTIONS,
  INVENTORY_POOL_ACTION_LABELS,
  INVENTORY_POOL_LABELS,
  type InventoryPoolAction,
  type InventoryPoolTransaction,
} from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Button } from "@/components/ui/button";

interface Snapshot {
  variant_id: string;
  product_title: string;
  variant_label: string;
  sku: string | null;
  category: string | null;
  price: number;
  warehouse_qty: number;
  in_transit_qty: number;
  return_qty: number;
  available_qty: number;
}

interface DetailResponse {
  variant: Snapshot;
  history: InventoryPoolTransaction[];
  historyTotal: number;
  page: number;
  pageSize: number;
}

export function ProductDetailClient({ variantId }: { variantId: string }) {
  const [data, setData] = useState<DetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [action, setAction] = useState<InventoryPoolAction | "">("");
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page) });
      if (from) params.set("from", from);
      if (to) params.set("to", to);
      if (action) params.set("action", action);
      const res = await fetch(`/api/inventory/pools/${variantId}?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) {
        setError("Could not load product detail.");
        return;
      }
      setData((await res.json()) as DetailResponse);
      setError(null);
    } catch {
      setError("Network error.");
    } finally {
      setLoading(false);
    }
  }, [variantId, page, from, to, action]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!data && loading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!data) return null;

  const totalPages = Math.max(1, Math.ceil(data.historyTotal / data.pageSize));

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">{data.variant.product_title}</CardTitle>
          <p className="text-sm text-muted-foreground">
            {data.variant.variant_label} {data.variant.sku ? `· ${data.variant.sku}` : ""} {data.variant.category ? `· ${data.variant.category}` : ""}
          </p>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            <div className="rounded-lg border p-4 text-center">
              <p className="text-2xl font-bold">{data.variant.warehouse_qty}</p>
              <p className="text-xs text-muted-foreground">Warehouse</p>
            </div>
            <div className="rounded-lg border p-4 text-center">
              <p className="text-2xl font-bold">{data.variant.in_transit_qty}</p>
              <p className="text-xs text-muted-foreground">In-Transit</p>
            </div>
            <div className="rounded-lg border p-4 text-center">
              <p className="text-2xl font-bold">{data.variant.return_qty}</p>
              <p className="text-xs text-muted-foreground">Return</p>
            </div>
            <div className="rounded-lg border p-4 text-center">
              <p className="text-2xl font-bold">{data.variant.available_qty}</p>
              <p className="text-xs text-muted-foreground">Available</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
          <CardTitle className="text-base">Transaction history</CardTitle>
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor="hist-from" className="text-xs">From</Label>
              <Input id="hist-from" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="hist-to" className="text-xs">To</Label>
              <Input id="hist-to" type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="hist-action" className="text-xs">Action</Label>
              <Select
                id="hist-action"
                value={action}
                onChange={(e) => { setAction(e.target.value as InventoryPoolAction | ""); setPage(1); }}
              >
                <option value="">All actions</option>
                {INVENTORY_POOL_ACTIONS.map((a) => (
                  <option key={a} value={a}>{INVENTORY_POOL_ACTION_LABELS[a]}</option>
                ))}
              </Select>
            </div>
            <Button asChild size="sm" variant="outline">
              <a href={`/api/inventory/pools/export?variantId=${variantId}`}>Export</a>
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {data.history.length === 0 ? (
            <p className="text-sm text-muted-foreground">No transactions recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date &amp; time</TableHead>
                    <TableHead>Action</TableHead>
                    <TableHead>From</TableHead>
                    <TableHead>To</TableHead>
                    <TableHead className="text-right">Quantity</TableHead>
                    <TableHead>Reference</TableHead>
                    <TableHead>Result</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.history.map((t) => (
                    <TableRow key={t.id}>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                        {new Date(t.performed_at).toLocaleString()}
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{INVENTORY_POOL_ACTION_LABELS[t.action]}</Badge>
                      </TableCell>
                      <TableCell className="text-sm">{INVENTORY_POOL_LABELS[t.from_pool]}</TableCell>
                      <TableCell className="text-sm">{INVENTORY_POOL_LABELS[t.to_pool]}</TableCell>
                      <TableCell className="text-right font-medium tabular-nums">+{t.quantity}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{t.reference_label}</TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                        W:{t.new_available} C:{t.new_in_transit} R:{t.new_return}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {data.historyTotal > 0 ? (
            <div className="mt-4 flex items-center justify-between">
              <p className="text-sm text-muted-foreground">
                Showing {(data.page - 1) * data.pageSize + 1}–{Math.min(data.page * data.pageSize, data.historyTotal)} of {data.historyTotal}
              </p>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </Button>
                <Button size="sm" variant="outline" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                  Next
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
