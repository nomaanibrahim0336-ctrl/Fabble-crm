"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  AUTOMATION_ACTION_LABELS,
  AUTOMATION_SCHEDULE_MODE_LABELS,
  AUTOMATION_SCHEDULE_MODES,
  AUTOMATION_TRIGGER_LABELS,
  AUTOMATION_TRIGGERS,
  parseAutomationConditions,
  sanitizeAutomationAction,
  serializeAutomationConditions,
  summarizeAutomationAction,
  summarizeAutomationConditions,
  validateAutomationActions,
  validateAutomationSchedule,
  type AutomationAction,
  type AutomationScheduleMode,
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import {
  ActionsBuilder,
  actionsToState,
  ConditionsBuilder,
  conditionsToState,
  emptyActionRow,
  type ActionRowState,
  type ConditionRowState,
} from "./automation-builder";

export interface AutomationRuleRow {
  id: string;
  name: string;
  trigger: AutomationTrigger;
  conditions: Record<string, unknown> | null;
  actions: AutomationAction[] | null;
  is_active: boolean;
  run_count: number;
  schedule_mode: AutomationScheduleMode;
  schedule_time: string | null;
  timezone: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  description: string | null;
  created_at: string;
  updated_at: string;
}

interface AutomationRunRow {
  id: string;
  entity_id: string | null;
  status: "running" | "success" | "failed" | "skipped";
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

function runStatusVariant(
  status: AutomationRunRow["status"],
): "default" | "secondary" | "destructive" {
  if (status === "success") return "default";
  if (status === "failed") return "destructive";
  return "secondary";
}

function formatRunDetail(detail: Record<string, unknown> | null): string {
  if (!detail || Object.keys(detail).length === 0) return "—";

  if (detail.reason === "conditions_not_met") return "Conditions not met";
  if (detail.reason === "outside_active_hours") return "Outside active hours";
  if (typeof detail.error === "string") {
    const action = detail.action as { type?: string } | undefined;
    const actionLabel = action?.type ? `${AUTOMATION_ACTION_LABELS[action.type as keyof typeof AUTOMATION_ACTION_LABELS] ?? action.type}: ` : "";
    return `${actionLabel}${detail.error}`;
  }
  if (typeof detail.trigger === "string") {
    return `Completed (${AUTOMATION_TRIGGER_LABELS[detail.trigger as keyof typeof AUTOMATION_TRIGGER_LABELS] ?? detail.trigger})`;
  }
  if (typeof detail.message === "string") return detail.message;

  try {
    return JSON.stringify(detail);
  } catch {
    return "—";
  }
}

interface RuleFormState {
  name: string;
  trigger: AutomationTrigger;
  conditions: ConditionRowState[];
  actions: ActionRowState[];
  schedule_mode: AutomationScheduleMode;
  schedule_time: string;
  timezone: string;
  quiet_hours_start: string;
  quiet_hours_end: string;
  description: string;
  is_active: boolean;
}

function emptyForm(): RuleFormState {
  return {
    name: "",
    trigger: AUTOMATION_TRIGGERS[0],
    conditions: [],
    actions: [emptyActionRow("send_wa_template")],
    schedule_mode: "event",
    schedule_time: "09:00",
    timezone: "Asia/Karachi",
    quiet_hours_start: "",
    quiet_hours_end: "",
    description: "",
    is_active: true,
  };
}

function ruleToForm(rule: AutomationRuleRow): RuleFormState {
  return {
    name: rule.name,
    trigger: rule.trigger,
    conditions: conditionsToState(parseAutomationConditions(rule.conditions)),
    actions: actionsToState(rule.actions),
    schedule_mode: rule.schedule_mode ?? "event",
    schedule_time: rule.schedule_time ?? "09:00",
    timezone: rule.timezone || "Asia/Karachi",
    quiet_hours_start: rule.quiet_hours_start ?? "",
    quiet_hours_end: rule.quiet_hours_end ?? "",
    description: rule.description ?? "",
    is_active: rule.is_active,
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
  const [listError, setListError] = React.useState<string | null>(null);

  async function handleToggle(rule: AutomationRuleRow) {
    setListError(null);
    setBusyId(rule.id);
    const result = await postJson(`/api/automations/${rule.id}`, "PATCH", { is_active: !rule.is_active });
    setBusyId(null);
    if (!result.ok) {
      setListError(result.error ?? "Failed to update rule.");
      return;
    }
    toast.success(rule.is_active ? "Rule deactivated." : "Rule activated.");
    router.refresh();
  }

  async function handleDelete(rule: AutomationRuleRow) {
    if (!window.confirm(`Delete the rule "${rule.name}"? This also removes its run log.`)) return;
    setListError(null);
    setBusyId(rule.id);
    const result = await postJson(`/api/automations/${rule.id}`, "DELETE");
    setBusyId(null);
    if (!result.ok) {
      setListError(result.error ?? "Failed to delete rule.");
      return;
    }
    toast.success("Rule deleted.");
    router.refresh();
  }

  return (
    <div className="space-y-4">
      {canEdit && (
        <div className="flex justify-end">
          <Button data-testid="automations-new-rule-button" onClick={() => setEditing("new")}>
            New rule
          </Button>
        </div>
      )}

      {listError && (
        <p role="alert" className="text-sm text-destructive">
          {listError}
        </p>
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
              <div className="min-w-0 space-y-1">
                <CardTitle className="text-lg">{rule.name}</CardTitle>
                <CardDescription>
                  Trigger: {AUTOMATION_TRIGGER_LABELS[rule.trigger]} ·{" "}
                  {AUTOMATION_SCHEDULE_MODE_LABELS[rule.schedule_mode ?? "event"]}
                  {rule.schedule_mode && rule.schedule_mode !== "event" && rule.schedule_time
                    ? ` @ ${rule.schedule_time} ${rule.timezone || ""}`
                    : ""}{" "}
                  · {(rule.actions ?? []).length} action{(rule.actions ?? []).length === 1 ? "" : "s"} · ran{" "}
                  {rule.run_count} time{rule.run_count === 1 ? "" : "s"}
                </CardDescription>
                <p className="text-xs text-muted-foreground">
                  When: {summarizeAutomationConditions(rule.conditions)}
                  {rule.description ? ` · ${rule.description}` : ""}
                </p>
              </div>
              <Badge variant={rule.is_active ? "default" : "secondary"}>
                {rule.is_active ? "Active" : "Inactive"}
              </Badge>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2">
              {(rule.actions ?? []).map((action, index) => (
                <Badge key={index} variant="outline" title={summarizeAutomationAction(action)}>
                  {AUTOMATION_ACTION_LABELS[action.type] ?? action.type}
                </Badge>
              ))}
            </CardContent>
            <CardFooter className="flex flex-wrap gap-2">
              <Button
                data-testid={`automation-view-runs-${rule.id}`}
                variant="outline"
                size="sm"
                onClick={() => setRunsRule(rule)}
              >
                View runs
              </Button>
              {canEdit && (
                <>
                  <Button
                    data-testid={`automation-edit-${rule.id}`}
                    variant="outline"
                    size="sm"
                    onClick={() => setEditing(rule)}
                  >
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
  const [form, setForm] = React.useState<RuleFormState>(() => (rule ? ruleToForm(rule) : emptyForm()));
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const name = form.name.trim();
    if (!name) {
      setError("Name is required.");
      return;
    }

    const conditions = serializeAutomationConditions(form.conditions);
    const actions = form.actions.map((row) => sanitizeAutomationAction(row.action));
    const actionsError = validateAutomationActions(actions);
    if (actionsError) {
      setError(actionsError);
      return;
    }

    const scheduleError = validateAutomationSchedule({
      schedule_mode: form.schedule_mode,
      schedule_time: form.schedule_mode === "event" ? form.schedule_time || null : form.schedule_time,
      timezone: form.timezone,
      quiet_hours_start: form.quiet_hours_start.trim() || null,
      quiet_hours_end: form.quiet_hours_end.trim() || null,
    });
    if (scheduleError) {
      setError(scheduleError);
      return;
    }

    setSaving(true);
    const body = {
      name,
      trigger: form.trigger,
      conditions,
      actions,
      is_active: form.is_active,
      schedule_mode: form.schedule_mode,
      schedule_time: form.schedule_mode === "event" ? form.schedule_time || null : form.schedule_time,
      timezone: form.timezone,
      quiet_hours_start: form.quiet_hours_start.trim() || null,
      quiet_hours_end: form.quiet_hours_end.trim() || null,
      description: form.description.trim() || null,
    };
    const result = rule
      ? await postJson(`/api/automations/${rule.id}`, "PATCH", body)
      : await postJson("/api/automations", "POST", body);
    setSaving(false);

    if (!result.ok) {
      setError(result.error ?? "Failed to save rule.");
      return;
    }
    toast.success(rule ? "Rule updated." : "Rule created.");
    onSaved();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <form onSubmit={handleSubmit} className="space-y-5">
          <DialogHeader>
            <DialogTitle>{rule ? "Edit rule" : "New automation rule"}</DialogTitle>
            <DialogDescription>
              Pick a trigger, optional conditions, and the actions to run in order — no JSON required.
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="rule-name">Name</Label>
              <Input
                id="rule-name"
                required
                value={form.name}
                onChange={(event) => setForm((prev) => ({ ...prev, name: event.target.value }))}
              />
            </div>

            <div className="space-y-2 sm:col-span-2">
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

            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="rule-description">Description</Label>
              <Input
                id="rule-description"
                value={form.description}
                placeholder="Operator notes"
                onChange={(event) => setForm((prev) => ({ ...prev, description: event.target.value }))}
              />
            </div>
          </div>

          <div className="space-y-3 rounded-lg border p-4">
            <div>
              <p className="text-sm font-medium">Schedule</p>
              <p className="text-xs text-muted-foreground">
                Event fires on trigger enqueue. Hourly/Daily fire from the Automation Clock tick.
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="schedule-mode">Mode</Label>
                <Select
                  id="schedule-mode"
                  value={form.schedule_mode}
                  onChange={(event) =>
                    setForm((prev) => ({
                      ...prev,
                      schedule_mode: event.target.value as AutomationScheduleMode,
                    }))
                  }
                >
                  {AUTOMATION_SCHEDULE_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {AUTOMATION_SCHEDULE_MODE_LABELS[mode]}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="schedule-time">Time (HH:MM)</Label>
                <Input
                  id="schedule-time"
                  type="time"
                  value={form.schedule_time}
                  disabled={form.schedule_mode === "event"}
                  onChange={(event) => setForm((prev) => ({ ...prev, schedule_time: event.target.value }))}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="schedule-tz">Timezone</Label>
                <Input
                  id="schedule-tz"
                  value={form.timezone}
                  onChange={(event) => setForm((prev) => ({ ...prev, timezone: event.target.value }))}
                />
              </div>
              <div className="flex items-end gap-2 pb-1">
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={form.is_active}
                    onChange={(event) => setForm((prev) => ({ ...prev, is_active: event.target.checked }))}
                  />
                  Active
                </label>
              </div>
              <div className="space-y-2">
                <Label htmlFor="active-start">Active hours start</Label>
                <Input
                  id="active-start"
                  type="time"
                  value={form.quiet_hours_start}
                  onChange={(event) =>
                    setForm((prev) => ({ ...prev, quiet_hours_start: event.target.value }))
                  }
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="active-end">Active hours end</Label>
                <Input
                  id="active-end"
                  type="time"
                  value={form.quiet_hours_end}
                  onChange={(event) => setForm((prev) => ({ ...prev, quiet_hours_end: event.target.value }))}
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Active hours (optional): event-mode rules skip outside this local window. Leave both empty for always-on.
            </p>
          </div>

          <ConditionsBuilder
            rows={form.conditions}
            onChange={(conditions) => setForm((prev) => ({ ...prev, conditions }))}
          />

          <ActionsBuilder
            rows={form.actions}
            onChange={(actions) => setForm((prev) => ({ ...prev, actions }))}
          />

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
                  <TableHead>Entity</TableHead>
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
                    <TableCell className="max-w-[8rem] truncate font-mono text-xs text-muted-foreground">
                      {run.entity_id ?? "—"}
                    </TableCell>
                    <TableCell className="max-w-xs text-xs text-muted-foreground" title={formatRunDetail(run.detail)}>
                      {formatRunDetail(run.detail)}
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
