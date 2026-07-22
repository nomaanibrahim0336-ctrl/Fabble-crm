"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AUTOMATION_ACTION_LABELS,
  AUTOMATION_TRIGGER_LABELS,
  AUTOMATION_TRIGGERS,
  type AutomationAction,
  type AutomationTrigger,
} from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export interface AutomationRuleRow {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  conditions: Record<string, unknown> | null;
  actions: AutomationAction[] | null;
  is_active: boolean;
  run_count: number;
  created_at: string;
  updated_at: string;
}

interface AutomationRunRow {
  id: string;
  entity_id: string | null;
  status: "success" | "failed" | "skipped";
  detail: Record<string, unknown> | null;
  created_at: string;
}

async function postJson(
  url: string,
  method: "POST" | "PATCH" | "DELETE",
  body?: unknown,
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  try {
    const response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok) return { ok: true, data: payload ?? undefined };
    const errorMessage = (payload?.error as { message?: string } | undefined)?.message;
    return { ok: false, error: errorMessage ?? `Request failed (${response.status}).` };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}

function runStatusVariant(status: AutomationRunRow["status"]): "default" | "secondary" | "destructive" {
  if (status === "success") return "default";
  if (status === "failed") return "destructive";
  return "secondary";
}

const ACTION_TYPES_HELP = Object.entries(AUTOMATION_ACTION_LABELS)
  .map(([type, label]) => `${type} (${label})`)
  .join(", ");

interface RuleFormState {
  name: string;
  trigger: AutomationTrigger;
  conditions: string;
  actions: string;
}

const EMPTY_FORM: RuleFormState = {
  name: "",
  trigger: AUTOMATION_TRIGGERS[0],
  conditions: "{}",
  actions: '[{"type": "send_wa_template", "template": ""}]',
};

function ruleToForm(rule: AutomationRuleRow): RuleFormState {
  return {
    name: rule.name,
    trigger: rule.trigger,
    conditions: JSON.stringify(rule.conditions ?? {}, null, 2),
    actions: JSON.stringify(rule.actions ?? [], null, 2),
  };
}

export function AutomationsList({
  rules,
  canEdit,
}: {
  rules: AutomationRuleRow[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = React.useState<AutomationRuleRow | "new" | null>(null);
  const [runsRule, setRunsRule] = React.useState<AutomationRuleRow | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  async function handleToggle(rule: AutomationRuleRow) {
    setBusyId(rule.id);
    const result = await postJson(`/api/automations/${rule.id}`, "PATCH", { is_active: !rule.is_active });
    setBusyId(null);
    if (result.ok) router.refresh();
  }

  async function handleDelete(rule: AutomationRuleRow) {
    if (!window.confirm(`Delete the rule "${rule.name}"? This also removes its run log.`)) return;
    setBusyId(rule.id);
    const result = await postJson(`/api/automations/${rule.id}`, "DELETE");
    setBusyId(null);
    if (result.ok) router.refresh();
  }

  return (
    <div className="space-y-4">
      {canEdit && (
        <div className="flex justify-end">
          <Button data-testid="automations-new-rule-button" onClick={() => setEditing("new")}>New rule</Button>
        </div>
      )}

      {rules.length === 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">No automation rules yet</CardTitle>
            <CardDescription>
              Create a rule to react to events like new orders, confirmations and shipment updates.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      <div className="space-y-3">
        {rules.map((rule) => (
          <Card key={rule.id}>
            <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
              <div>
                <CardTitle className="text-lg">{rule.name}</CardTitle>
                <CardDescription>
                  Trigger: {AUTOMATION_TRIGGER_LABELS[rule.trigger]} · {(rule.actions ?? []).length} action
                  {(rule.actions ?? []).length === 1 ? "" : "s"} · ran {rule.run_count} time
                  {rule.run_count === 1 ? "" : "s"}
                </CardDescription>
              </div>
              <Badge variant={rule.is_active ? "default" : "secondary"}>
                {rule.is_active ? "Active" : "Inactive"}
              </Badge>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {(rule.actions ?? []).map((action, index) => (
                <Badge key={index} variant="outline">
                  {AUTOMATION_ACTION_LABELS[action.type] ?? action.type}
                </Badge>
              ))}
            </CardContent>
            <CardFooter className="flex flex-wrap gap-2">
              <Button data-testid={`automation-view-runs-${rule.id}`} variant="outline" size="sm" onClick={() => setRunsRule(rule)}>
                View runs
              </Button>
              {canEdit && (
                <>
                  <Button data-testid={`automation-edit-${rule.id}`} variant="outline" size="sm" onClick={() => setEditing(rule)}>
                    Edit
                  </Button>
                  <Button
                    data-testid={`automation-toggle-${rule.id}`}
                    variant="outline"
                    size="sm"
                    disabled={busyId === rule.id}
                    onClick={() => handleToggle(rule)}
                  >
                    {rule.is_active ? "Deactivate" : "Activate"}
                  </Button>
                  <Button
                    data-testid={`automation-delete-${rule.id}`}
                    variant="destructive"
                    size="sm"
                    disabled={busyId === rule.id}
                    onClick={() => handleDelete(rule)}
                  >
                    Delete
                  </Button>
                </>
              )}
            </CardFooter>
          </Card>
        ))}
      </div>

      {editing && (
        <RuleDialog
          rule={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            router.refresh();
          }}
        />
      )}

      {runsRule && <RunsDialog rule={runsRule} onClose={() => setRunsRule(null)} />}
    </div>
  );
}

function RuleDialog({
  rule,
  onClose,
  onSaved,
}: {
  rule: AutomationRuleRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = React.useState<RuleFormState>(rule ? ruleToForm(rule) : EMPTY_FORM);
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    let conditions: Record<string, unknown> | null = null;
    let actions: AutomationAction[];
    try {
      const parsedConditions = JSON.parse(form.conditions || "{}");
      conditions = Object.keys(parsedConditions).length === 0 ? null : parsedConditions;
    } catch {
      setError("Conditions must be valid JSON (e.g. {} or {\"payment_method\": \"cod\"}).");
      return;
    }
    try {
      actions = JSON.parse(form.actions || "[]");
      if (!Array.isArray(actions) || actions.length === 0) {
        throw new Error("Actions must be a non-empty array.");
      }
    } catch {
      setError('Actions must be a valid JSON array, e.g. [{"type": "send_wa_template", "template": "..."}].');
      return;
    }

    setSaving(true);
    const body = { name: form.name, trigger: form.trigger, conditions, actions };
    const result = rule
      ? await postJson(`/api/automations/${rule.id}`, "PATCH", body)
      : await postJson("/api/automations", "POST", body);
    setSaving(false);

    if (!result.ok) {
      setError(result.error ?? "Failed to save rule.");
      return;
    }
    onSaved();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{rule ? "Edit rule" : "New automation rule"}</DialogTitle>
            <DialogDescription>
              Define a trigger, optional conditions, and the actions to run in order.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2">
            <Label htmlFor="rule-name">Name</Label>
            <Input
              id="rule-name"
              required
              value={form.name}
              onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="rule-trigger">Trigger</Label>
            <Select
              id="rule-trigger"
              value={form.trigger}
              onChange={(event) =>
                setForm((prev) => ({ ...prev, trigger: event.target.value as AutomationTrigger }))
              }
            >
              {AUTOMATION_TRIGGERS.map((trigger) => (
                <option key={trigger} value={trigger}>
                  {AUTOMATION_TRIGGER_LABELS[trigger]}
                </option>
              ))}
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="rule-conditions">Conditions (JSON)</Label>
            <Textarea
              id="rule-conditions"
              rows={3}
              className="font-mono text-xs"
              value={form.conditions}
              onChange={(event) => setForm((prev) => ({ ...prev, conditions: event.target.value }))}
            />
            <p className="text-xs text-muted-foreground">
              {"Empty {} matches every event. Use \"<field>_in\": [...] for one-of matches."}
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="rule-actions">Actions (JSON array, run in order)</Label>
            <Textarea
              id="rule-actions"
              rows={6}
              className="font-mono text-xs"
              value={form.actions}
              onChange={(event) => setForm((prev) => ({ ...prev, actions: event.target.value }))}
            />
            <p className="text-xs text-muted-foreground">Action types: {ACTION_TYPES_HELP}.</p>
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button data-testid="automation-save-button" type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RunsDialog({ rule, onClose }: { rule: AutomationRuleRow; onClose: () => void }) {
  const [runs, setRuns] = React.useState<AutomationRunRow[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    fetch(`/api/automations/${rule.id}/runs`)
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        if (json?.error) {
          setError(json.error.message ?? "Failed to load run log.");
          return;
        }
        setRuns(json.runs ?? []);
      })
      .catch(() => {
        if (!cancelled) setError("Failed to load run log.");
      });
    return () => {
      cancelled = true;
    };
  }, [rule.id]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Run log — {rule.name}</DialogTitle>
          <DialogDescription>Most recent executions of this rule.</DialogDescription>
        </DialogHeader>

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        {!error && runs === null && <p className="text-sm text-muted-foreground">Loading…</p>}

        {runs && runs.length === 0 && <p className="text-sm text-muted-foreground">No runs logged yet.</p>}

        {runs && runs.length > 0 && (
          <div className="max-h-96 overflow-y-auto rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Detail</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.map((run) => (
                  <TableRow key={run.id}>
                    <TableCell className="whitespace-nowrap text-sm">
                      {new Date(run.created_at).toLocaleString()}
                    </TableCell>
                    <TableCell>
                      <Badge variant={runStatusVariant(run.status)}>{run.status}</Badge>
                    </TableCell>
                    <TableCell className="max-w-xs truncate text-xs text-muted-foreground">
                      {run.detail ? JSON.stringify(run.detail) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
