"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  INVENTORY_POOL_ACTIONS,
  INVENTORY_POOL_ACTION_LABELS,
  LIVE_INVENTORY_STATUS_LABELS,
  type InventoryPoolAction,
  type LiveInventoryRow,
  type LiveInventorySummary,
  type LiveInventoryStatus,
} from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { postJson } from "@/lib/http";

interface Props {
  canAdjust: boolean;
}

// Map lookup (rather than bracket-indexing INVENTORY_POOL_ACTION_LABELS with
// a runtime variable) so the toast message below doesn't trip
// security/detect-object-injection.
const INVENTORY_POOL_ACTION_LABEL_BY_ACTION = new Map(Object.entries(INVENTORY_POOL_ACTION_LABELS)) as Map<
  InventoryPoolAction,
  string
>;

const STOCK_FILTERS: { value: LiveInventoryStatus | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "in_stock", label: "In Stock" },
  { value: "low_stock", label: "Low Stock" },
  { value: "out_of_stock", label: "Out of Stock" },
];

const STATUS_BADGE_CLASS: Record<LiveInventoryStatus, string> = {
  in_stock: "border-emerald-200 bg-emerald-50 text-emerald-700",
  low_stock: "border-amber-200 bg-amber-50 text-amber-700",
  out_of_stock: "border-red-200 bg-red-50 text-red-700",
};

const STATUS_DOT: Record<LiveInventoryStatus, string> = {
  in_stock: "🟢",
  low_stock: "🟡",
  out_of_stock: "🔴",
};

interface ListResponse {
  items: LiveInventoryRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: LiveInventorySummary;
  categories: string[];
}

function ActionDialog({ row, onClose, onSaved }: { row: LiveInventoryRow; onClose: () => void; onSaved: () => void }) {
  const [action, setAction] = useState<InventoryPoolAction>("handover");
  const [quantity, setQuantity] = useState("1");
  const [referenceLabel, setReferenceLabel] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const maxByAction: Record<InventoryPoolAction, number> = {
    handover: row.warehouse_qty,
    delivery: row.in_transit_qty,
    return_initiate: row.in_transit_qty,
    return_restock: row.return_qty,
  };

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const result = await postJson("/api/inventory/pools/actions", "POST", {
      variant_id: row.variant_id,
      action,
      quantity: parseInt(quantity, 10),
      reference_label: referenceLabel.trim(),
      notes: notes.trim() || null,
    });
    setSaving(false);
    if (!result.ok) {
      setError(result.error ?? "Could not save.");
      return;
    }
    toast.success(`${INVENTORY_POOL_ACTION_LABEL_BY_ACTION.get(action) ?? action} recorded.`);
    onSaved();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Live Inventory action</DialogTitle>
          </DialogHeader>

          <p className="text-sm text-muted-foreground">
            {row.product_title} — {row.variant_label} {row.sku ? `(${row.sku})` : ""}
          </p>

          <div className="grid grid-cols-3 gap-2 text-center text-xs">
            <div className="rounded-md border p-2">
              <div className="font-semibold">{row.warehouse_qty}</div>
              <div className="text-muted-foreground">Warehouse</div>
            </div>
            <div className="rounded-md border p-2">
              <div className="font-semibold">{row.in_transit_qty}</div>
              <div className="text-muted-foreground">In-Transit</div>
            </div>
            <div className="rounded-md border p-2">
              <div className="font-semibold">{row.return_qty}</div>
              <div className="text-muted-foreground">Return</div>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="pool-action">Action</Label>
            <Select id="pool-action" value={action} onChange={(e) => setAction(e.target.value as InventoryPoolAction)}>
              {INVENTORY_POOL_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {INVENTORY_POOL_ACTION_LABELS[a]}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="pool-qty">Quantity (max {maxByAction[action]})</Label>
            <Input
              id="pool-qty"
              type="number"
              min={1}
              max={maxByAction[action]}
              required
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="pool-ref">Reference (order or return ID)</Label>
            <Input
              id="pool-ref"
              required
              value={referenceLabel}
              onChange={(e) => setReferenceLabel(e.target.value)}
              placeholder="e.g. Order #1007 or RET-2026-0801"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="pool-notes">Notes (optional)</Label>
            <Input id="pool-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>

          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function LiveInventoryClient({ canAdjust }: Props) {
  const [data, setData] = useState<ListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [stock, setStock] = useState<LiveInventoryStatus | "all">("all");
  const [page, setPage] = useState(1);
  const [actionRow, setActionRow] = useState<LiveInventoryRow | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page) });
      if (q) params.set("q", q);
      if (category) params.set("category", category);
      if (stock !== "all") params.set("stock", stock);
      const res = await fetch(`/api/inventory/pools?${params.toString()}`, { cache: "no-store" });
      if (!res.ok) {
        setError("Could not load Live Inventory.");
        return;
      }
      setData((await res.json()) as ListResponse);
      setError(null);
    } catch {
      setError("Network error.");
    } finally {
      setLoading(false);
    }
  }, [page, q, category, stock]);

  useEffect(() => {
    void load();
  }, [load]);

  function handleSearch(value: string) {
    setQ(value);
    setPage(1);
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Total Products</p>
            <p className="text-2xl font-bold">{data?.summary.total_products ?? "—"}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Warehouse Stock</p>
            <p className="text-2xl font-bold">{data?.summary.warehouse_qty ?? "—"}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">In-Transit Stock</p>
            <p className="text-2xl font-bold">{data?.summary.in_transit_qty ?? "—"}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Return Stock</p>
            <p className="text-2xl font-bold">{data?.summary.return_qty ?? "—"}</p>
          </CardContent>
        </Card>
        <Card className="col-span-2 sm:col-span-1">
          <CardContent className="p-4">
            <p className="text-xs text-muted-foreground">Available Stock</p>
            <p className="text-2xl font-bold">{data?.summary.available_qty ?? "—"}</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 space-y-0">
          <CardTitle className="text-base">Live Inventory</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              placeholder="Search product or SKU…"
              value={q}
              onChange={(e) => handleSearch(e.target.value)}
              className="w-48"
            />
            <Select
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setPage(1);
              }}
              className="w-40"
            >
              <option value="">All categories</option>
              {(data?.categories ?? []).map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </Select>
            <div className="flex gap-1">
              {STOCK_FILTERS.map((f) => (
                <Button
                  key={f.value}
                  size="sm"
                  variant={stock === f.value ? "default" : "outline"}
                  onClick={() => {
                    setStock(f.value);
                    setPage(1);
                  }}
                >
                  {f.label}
                </Button>
              ))}
            </div>
            <Button asChild size="sm" variant="outline">
              <a href="/api/inventory/pools/export">Export</a>
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : !data || data.items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No products found.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>#</TableHead>
                    <TableHead>SKU</TableHead>
                    <TableHead>Product Name</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead className="text-right">Warehouse</TableHead>
                    <TableHead className="text-right">In-Transit</TableHead>
                    <TableHead className="text-right">Return</TableHead>
                    <TableHead className="text-right">Available</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.items.map((row, i) => (
                    <TableRow key={row.variant_id}>
                      <TableCell className="text-muted-foreground">{(data.page - 1) * data.pageSize + i + 1}</TableCell>
                      <TableCell className="font-mono text-xs">{row.sku ?? "—"}</TableCell>
                      <TableCell>
                        <Link href={`/inventory/live/${row.variant_id}`} className="font-medium hover:underline">
                          {row.product_title}
                        </Link>
                        <p className="text-xs text-muted-foreground">{row.variant_label}</p>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{row.category ?? "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.warehouse_qty}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.in_transit_qty}</TableCell>
                      <TableCell className="text-right tabular-nums">{row.return_qty}</TableCell>
                      <TableCell className="text-right font-medium tabular-nums">{row.available_qty}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className={STATUS_BADGE_CLASS[row.status]}>
                          {STATUS_DOT[row.status]} {LIVE_INVENTORY_STATUS_LABELS[row.status]}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end gap-2">
                          <Button size="sm" variant="outline" asChild>
                            <Link href={`/inventory/live/${row.variant_id}`}>View</Link>
                          </Button>
                          {canAdjust ? (
                            <Button size="sm" onClick={() => setActionRow(row)}>Action</Button>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {data && data.total > 0 ? (
            <div className="mt-4 flex items-center justify-between">
              <p className="text-sm text-muted-foreground">
                Showing {(data.page - 1) * data.pageSize + 1}–{Math.min(data.page * data.pageSize, data.total)} of {data.total}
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

      {actionRow ? (
        <ActionDialog
          row={actionRow}
          onClose={() => setActionRow(null)}
          onSaved={() => {
            setActionRow(null);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
