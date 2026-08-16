"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { MARKETING_CHANNELS, MARKETING_CHANNEL_LABELS, type MarketingChannel, type MarketingSpend } from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

interface Props {
  canEdit: boolean;
  onMutated?: () => void;
}

function fmt(n: number) {
  return "PKR " + n.toLocaleString("en-PK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatDate(iso: string) {
  return new Date(iso + "T00:00:00").toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

async function apiJson(url: string, method: string, body?: unknown) {
  return fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

interface FormState {
  spend_date: string;
  channel: MarketingChannel;
  amount: string;
  notes: string;
}

function emptyForm(): FormState {
  return { spend_date: todayISO(), channel: "meta", amount: "", notes: "" };
}

function SpendDialog({
  initial,
  onClose,
  onSaved,
}: {
  initial?: MarketingSpend;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FormState>(
    initial
      ? { spend_date: initial.spend_date, channel: initial.channel, amount: String(initial.amount), notes: initial.notes ?? "" }
      : emptyForm(),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const payload = {
      spend_date: form.spend_date,
      channel: form.channel,
      amount: parseFloat(form.amount),
      notes: form.notes.trim() || null,
    };
    try {
      const res = initial
        ? await apiJson(`/api/accounting/marketing-spend/${initial.id}`, "PATCH", payload)
        : await apiJson("/api/accounting/marketing-spend", "POST", payload);
      if (!res.ok) {
        const data = (await res.json()) as { error?: { message?: string } };
        setError(data.error?.message ?? "Could not save.");
        return;
      }
      toast.success(initial ? "Marketing spend updated." : "Marketing spend added.");
      onSaved();
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{initial ? "Edit marketing spend" : "Add marketing spend"}</DialogTitle>
          </DialogHeader>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ms-date">Date</Label>
              <Input
                id="ms-date"
                type="date"
                required
                value={form.spend_date}
                onChange={(e) => setForm((f) => ({ ...f, spend_date: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ms-channel">Channel</Label>
              <Select
                id="ms-channel"
                value={form.channel}
                onChange={(e) => setForm((f) => ({ ...f, channel: e.target.value as MarketingChannel }))}
              >
                {MARKETING_CHANNELS.map((c) => (
                  <option key={c} value={c}>{MARKETING_CHANNEL_LABELS[c]}</option>
                ))}
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ms-amount">Amount (PKR)</Label>
            <Input
              id="ms-amount"
              type="number"
              min={0.01}
              step={0.01}
              required
              value={form.amount}
              onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
              placeholder="0.00"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="ms-notes">Notes (optional)</Label>
            <Textarea
              id="ms-notes"
              maxLength={500}
              rows={2}
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              placeholder="Campaign name, ad set, etc."
            />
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

export function MarketingSpendTable({ canEdit, onMutated }: Props) {
  const router = useRouter();
  const [items, setItems] = useState<MarketingSpend[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<MarketingSpend | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/accounting/marketing-spend", { cache: "no-store" });
      if (!res.ok) { setError("Could not load marketing spend."); return; }
      const data = (await res.json()) as { items: MarketingSpend[] };
      setItems(data.items);
      setError(null);
    } catch {
      setError("Network error.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  function onSaved() {
    setAdding(false);
    setEditing(null);
    void load();
    onMutated?.();
    router.refresh();
  }

  function handleDelete(id: string) {
    startTransition(async () => {
      setDeletingId(id);
      try {
        await fetch(`/api/accounting/marketing-spend/${id}`, { method: "DELETE" });
        toast.success("Marketing spend deleted.");
        void load();
        onMutated?.();
        router.refresh();
      } finally {
        setDeletingId(null);
      }
    });
  }

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4 space-y-0">
          <CardTitle className="text-base">Marketing Spend</CardTitle>
          {canEdit && (
            <Button size="sm" onClick={() => setAdding(true)}>Add spend</Button>
          )}
        </CardHeader>
        <CardContent>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : items.length === 0 ? (
            <p className="text-sm text-muted-foreground">No marketing spend recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Channel</TableHead>
                    <TableHead>Notes</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    {canEdit && <TableHead />}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="whitespace-nowrap text-sm">{formatDate(item.spend_date)}</TableCell>
                      <TableCell>
                        <Badge variant="outline">{MARKETING_CHANNEL_LABELS[item.channel]}</Badge>
                      </TableCell>
                      <TableCell className="max-w-xs truncate text-sm text-muted-foreground">{item.notes ?? "—"}</TableCell>
                      <TableCell className="text-right text-sm font-medium tabular-nums">{fmt(item.amount)}</TableCell>
                      {canEdit && (
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            <Button size="sm" variant="outline" onClick={() => setEditing(item)}>Edit</Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={deletingId === item.id}
                              onClick={() => handleDelete(item.id)}
                              className="text-destructive hover:text-destructive"
                            >
                              {deletingId === item.id ? "Deleting…" : "Delete"}
                            </Button>
                          </div>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {adding && <SpendDialog onClose={() => setAdding(false)} onSaved={onSaved} />}
      {editing && <SpendDialog initial={editing} onClose={() => setEditing(null)} onSaved={onSaved} />}
    </>
  );
}
