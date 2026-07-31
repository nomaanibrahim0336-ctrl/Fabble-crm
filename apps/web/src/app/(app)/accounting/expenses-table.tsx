"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS, type Expense, type ExpenseCategory } from "@fabble/shared";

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
  const res = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  return res;
}

interface ExpenseFormState {
  category: ExpenseCategory;
  amount: string;
  description: string;
  expense_date: string;
  reference: string;
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function emptyForm(): ExpenseFormState {
  return { category: "operational", amount: "", description: "", expense_date: todayISO(), reference: "" };
}

function ExpenseDialog({
  initial,
  onClose,
  onSaved,
}: {
  initial?: Expense;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<ExpenseFormState>(
    initial
      ? {
          category: initial.category,
          amount: String(initial.amount),
          description: initial.description,
          expense_date: initial.expense_date,
          reference: initial.reference ?? "",
        }
      : emptyForm(),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const payload = {
      category: form.category,
      amount: parseFloat(form.amount),
      description: form.description.trim(),
      expense_date: form.expense_date,
      reference: form.reference.trim() || null,
    };
    try {
      const res = initial
        ? await apiJson(`/api/accounting/expenses/${initial.id}`, "PATCH", payload)
        : await apiJson("/api/accounting/expenses", "POST", payload);
      if (!res.ok) {
        const data = (await res.json()) as { error?: { message?: string } };
        setError(data.error?.message ?? "Could not save.");
        return;
      }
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
            <DialogTitle>{initial ? "Edit expense" : "Add expense"}</DialogTitle>
          </DialogHeader>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="exp-category">Category</Label>
              <Select
                id="exp-category"
                value={form.category}
                onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as ExpenseCategory }))}
              >
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{EXPENSE_CATEGORY_LABELS[c]}</option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exp-amount">Amount (PKR)</Label>
              <Input
                id="exp-amount"
                type="number"
                min={0.01}
                step={0.01}
                required
                value={form.amount}
                onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
                placeholder="0.00"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="exp-desc">Description</Label>
            <Textarea
              id="exp-desc"
              required
              maxLength={500}
              rows={2}
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="e.g. Monthly office rent"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="exp-date">Date</Label>
              <Input
                id="exp-date"
                type="date"
                required
                value={form.expense_date}
                onChange={(e) => setForm((f) => ({ ...f, expense_date: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exp-ref">Reference (optional)</Label>
              <Input
                id="exp-ref"
                value={form.reference}
                onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))}
                placeholder="Invoice / receipt #"
              />
            </div>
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

export function ExpensesTable({ canEdit, onMutated }: Props) {
  const router = useRouter();
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Expense | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/accounting/expenses?limit=200", { cache: "no-store" });
      if (!res.ok) { setError("Could not load expenses."); return; }
      const data = (await res.json()) as { expenses: Expense[] };
      setExpenses(data.expenses);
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
        await fetch(`/api/accounting/expenses/${id}`, { method: "DELETE" });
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
          <CardTitle className="text-base">Expenses</CardTitle>
          {canEdit && (
            <Button size="sm" onClick={() => setAdding(true)}>Add expense</Button>
          )}
        </CardHeader>
        <CardContent>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : expenses.length === 0 ? (
            <p className="text-sm text-muted-foreground">No expenses recorded yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead>Reference</TableHead>
                    <TableHead className="text-right">Amount</TableHead>
                    {canEdit && <TableHead />}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {expenses.map((exp) => (
                    <TableRow key={exp.id}>
                      <TableCell className="whitespace-nowrap text-sm">{formatDate(exp.expense_date)}</TableCell>
                      <TableCell>
                        <Badge variant="outline">{EXPENSE_CATEGORY_LABELS[exp.category]}</Badge>
                      </TableCell>
                      <TableCell className="max-w-xs truncate text-sm">{exp.description}</TableCell>
                      <TableCell className="text-sm text-muted-foreground">{exp.reference ?? "—"}</TableCell>
                      <TableCell className="text-right text-sm font-medium tabular-nums">{fmt(exp.amount)}</TableCell>
                      {canEdit && (
                        <TableCell className="text-right">
                          <div className="flex justify-end gap-2">
                            <Button size="sm" variant="outline" onClick={() => setEditing(exp)}>Edit</Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={deletingId === exp.id}
                              onClick={() => handleDelete(exp.id)}
                              className="text-destructive hover:text-destructive"
                            >
                              {deletingId === exp.id ? "Deleting…" : "Delete"}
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

      {adding && <ExpenseDialog onClose={() => setAdding(false)} onSaved={onSaved} />}
      {editing && <ExpenseDialog initial={editing} onClose={() => setEditing(null)} onSaved={onSaved} />}
    </>
  );
}
