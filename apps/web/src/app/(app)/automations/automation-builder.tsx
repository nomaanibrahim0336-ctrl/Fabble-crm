"use client";

import * as React from "react";
import {
  AUTOMATION_ACTION_LABELS,
  AUTOMATION_ACTION_TYPES,
  AUTOMATION_CONDITION_FIELDS,
  getAutomationConditionField,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  sanitizeAutomationAction,
  summarizeAutomationAction,
  summarizeAutomationCondition,
  type AutomationAction,
  type AutomationActionType,
  type AutomationConditionRow,
} from "@fabble/shared";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

interface WaTemplateOption {
  id: string;
  name: string;
  language: string;
}

let conditionKeySeq = 0;
function nextConditionKey(): string {
  conditionKeySeq += 1;
  return `cond-${conditionKeySeq}`;
}

let actionKeySeq = 0;
function nextActionKey(): string {
  actionKeySeq += 1;
  return `action-${actionKeySeq}`;
}

export interface ConditionRowState extends AutomationConditionRow {
  key: string;
}

export interface ActionRowState {
  key: string;
  action: AutomationAction;
}

export function conditionsToState(
  rows: AutomationConditionRow[],
): ConditionRowState[] {
  return rows.map((row) => ({ ...row, key: nextConditionKey() }));
}

export function actionsToState(actions: AutomationAction[] | null | undefined): ActionRowState[] {
  const list = actions?.length ? actions : [{ type: "send_wa_template" as const, template: "" }];
  return list.map((action) => ({ key: nextActionKey(), action: sanitizeAutomationAction(action) }));
}

export function emptyConditionRow(): ConditionRowState {
  return {
    key: nextConditionKey(),
    field: AUTOMATION_CONDITION_FIELDS[0]?.key ?? "payment_method",
    operator: "eq",
    value: "",
    values: [],
  };
}

function emptyAction(type: AutomationActionType = "send_wa_template"): AutomationAction {
  switch (type) {
    case "send_wa_template":
      return { type, template: "" };
    case "trigger_manychat_flow":
      return { type, flow_ns: "" };
    case "add_tag":
      return { type, tag: "" };
    case "change_status":
      return { type, status: "confirmed" };
    case "notify_team":
    case "create_task":
      return { type, message: "" };
    case "wait":
      return { type, minutes: 5 };
    default:
      return { type };
  }
}

export function emptyActionRow(type?: AutomationActionType): ActionRowState {
  return { key: nextActionKey(), action: emptyAction(type) };
}

function useApprovedTemplates(): { templates: WaTemplateOption[]; loading: boolean } {
  const [templates, setTemplates] = React.useState<WaTemplateOption[]>([]);
  const [loading, setLoading] = React.useState(true);

  React.useEffect(() => {
    let cancelled = false;
    fetch("/api/wa-templates?status=APPROVED")
      .then((res) => res.json() as Promise<{ templates?: WaTemplateOption[] }>)
      .then((json) => {
        if (!cancelled) setTemplates(json.templates ?? []);
      })
      .catch(() => {
        if (!cancelled) setTemplates([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return { templates, loading };
}

export function ConditionsBuilder({
  rows,
  onChange,
}: {
  rows: ConditionRowState[];
  onChange: (rows: ConditionRowState[]) => void;
}) {
  function updateRow(key: string, patch: Partial<AutomationConditionRow>) {
    onChange(
      rows.map((row) => {
        if (row.key !== key) return row;
        const next = { ...row, ...patch };
        if (patch.field && patch.field !== row.field) {
          next.value = "";
          next.values = [];
        }
        if (patch.operator && patch.operator !== row.operator) {
          if (patch.operator === "in") {
            next.values = row.value.trim() ? [row.value.trim()] : [];
            next.value = "";
          } else {
            next.value = row.values[0] ?? "";
            next.values = [];
          }
        }
        return next;
      }),
    );
  }

  return (
    <div className="space-y-3" data-testid="automation-conditions-builder">
      <div className="flex items-center justify-between gap-2">
        <div>
          <Label>Conditions</Label>
          <p className="text-xs text-muted-foreground">
            Optional filters — leave empty to match every event of this trigger.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="automation-add-condition"
          onClick={() => onChange([...rows, emptyConditionRow()])}
        >
          <Plus className="mr-1 h-3.5 w-3.5" />
          Add condition
        </Button>
      </div>

      {rows.length === 0 && (
        <p className="rounded-md border border-dashed px-3 py-4 text-sm text-muted-foreground">
          No conditions — this rule runs for every matching trigger event.
        </p>
      )}

      <div className="space-y-2">
        {rows.map((row) => {
          const def = getAutomationConditionField(row.field);
          const knownFields = new Set(AUTOMATION_CONDITION_FIELDS.map((f) => f.key));
          const showCustomField = Boolean(row.field && !knownFields.has(row.field));

          return (
            <div
              key={row.key}
              className="grid gap-2 rounded-md border bg-muted/30 p-3 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,0.8fr)_minmax(0,1.4fr)_auto]"
              data-testid="automation-condition-row"
            >
              <div className="space-y-1">
                <Label className="text-xs">Field</Label>
                <Select
                  aria-label="Condition field"
                  value={knownFields.has(row.field) ? row.field : "__custom__"}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (next === "__custom__") {
                      updateRow(row.key, { field: showCustomField ? row.field : "custom_field" });
                      return;
                    }
                    updateRow(row.key, { field: next });
                  }}
                >
                  {AUTOMATION_CONDITION_FIELDS.map((field) => (
                    <option key={field.key} value={field.key}>
                      {field.label}
                    </option>
                  ))}
                  <option value="__custom__">Custom field…</option>
                </Select>
                {(showCustomField || (!knownFields.has(row.field) && row.field === "custom_field")) && (
                  <Input
                    aria-label="Custom condition field"
                    placeholder="field_name"
                    value={row.field === "custom_field" ? "" : row.field}
                    onChange={(event) =>
                      updateRow(row.key, { field: event.target.value.trim() || "custom_field" })
                    }
                  />
                )}
              </div>

              <div className="space-y-1">
                <Label className="text-xs">Match</Label>
                <Select
                  aria-label="Condition operator"
                  value={row.operator}
                  onChange={(event) =>
                    updateRow(row.key, { operator: event.target.value as "eq" | "in" })
                  }
                >
                  <option value="eq">Equals</option>
                  <option value="in">Is one of</option>
                </Select>
              </div>

              <div className="space-y-1">
                <Label className="text-xs">Value</Label>
                {row.operator === "in" ? (
                  def?.kind === "enum" && def.options ? (
                    <div className="max-h-28 space-y-1 overflow-y-auto rounded-md border bg-background p-2">
                      {def.options.map((option) => {
                        const checked = row.values.includes(option);
                        return (
                          <label key={option} className="flex items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(event) => {
                                const values = event.target.checked
                                  ? [...row.values, option]
                                  : row.values.filter((v) => v !== option);
                                updateRow(row.key, { values });
                              }}
                            />
                            {def.optionLabels?.[option] ?? option}
                          </label>
                        );
                      })}
                    </div>
                  ) : (
                    <Input
                      aria-label="Condition values"
                      placeholder="Comma-separated values"
                      value={row.values.join(", ")}
                      onChange={(event) =>
                        updateRow(row.key, {
                          values: event.target.value
                            .split(",")
                            .map((part) => part.trim())
                            .filter(Boolean),
                        })
                      }
                    />
                  )
                ) : def?.kind === "enum" && def.options ? (
                  <Select
                    aria-label="Condition value"
                    value={row.value}
                    onChange={(event) => updateRow(row.key, { value: event.target.value })}
                  >
                    <option value="">Select…</option>
                    {def.options.map((option) => (
                      <option key={option} value={option}>
                        {def.optionLabels?.[option] ?? option}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    aria-label="Condition value"
                    type={def?.kind === "number" ? "number" : "text"}
                    placeholder={def?.kind === "number" ? "0" : "Value"}
                    value={row.value}
                    onChange={(event) => updateRow(row.key, { value: event.target.value })}
                  />
                )}
              </div>

              <div className="flex items-end justify-end">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="Remove condition"
                  onClick={() => onChange(rows.filter((r) => r.key !== row.key))}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>

              {(row.value || row.values.length > 0) && (
                <p className="sm:col-span-4 text-xs text-muted-foreground">
                  {summarizeAutomationCondition(row)}
                </p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ActionsBuilder({
  rows,
  onChange,
}: {
  rows: ActionRowState[];
  onChange: (rows: ActionRowState[]) => void;
}) {
  const { templates, loading: templatesLoading } = useApprovedTemplates();

  function updateAction(key: string, action: AutomationAction) {
    onChange(rows.map((row) => (row.key === key ? { ...row, action } : row)));
  }

  function move(key: string, direction: -1 | 1) {
    const index = rows.findIndex((row) => row.key === key);
    if (index < 0) return;
    const target = index + direction;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    const [item] = next.splice(index, 1);
    if (!item) return;
    next.splice(target, 0, item);
    onChange(next);
  }

  return (
    <div className="space-y-3" data-testid="automation-actions-builder">
      <div className="flex items-center justify-between gap-2">
        <div>
          <Label>Actions</Label>
          <p className="text-xs text-muted-foreground">Run in order from top to bottom.</p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="automation-add-action"
          onClick={() => onChange([...rows, emptyActionRow()])}
        >
          <Plus className="mr-1 h-3.5 w-3.5" />
          Add action
        </Button>
      </div>

      <div className="space-y-2">
        {rows.map((row, index) => (
          <div
            key={row.key}
            className="space-y-3 rounded-md border bg-muted/30 p-3"
            data-testid="automation-action-row"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge variant="secondary">Step {index + 1}</Badge>
                <span className="text-xs text-muted-foreground">{summarizeAutomationAction(row.action)}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="Move action up"
                  disabled={index === 0}
                  onClick={() => move(row.key, -1)}
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="Move action down"
                  disabled={index === rows.length - 1}
                  onClick={() => move(row.key, 1)}
                >
                  <ArrowDown className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="Remove action"
                  disabled={rows.length === 1}
                  onClick={() => onChange(rows.filter((r) => r.key !== row.key))}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2">
                <Label className="text-xs">Action type</Label>
                <Select
                  aria-label="Action type"
                  value={row.action.type}
                  onChange={(event) =>
                    updateAction(row.key, emptyAction(event.target.value as AutomationActionType))
                  }
                >
                  {AUTOMATION_ACTION_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {AUTOMATION_ACTION_LABELS[type]}
                    </option>
                  ))}
                </Select>
              </div>

              {row.action.type === "send_wa_template" && (
                <div className="space-y-1 sm:col-span-2">
                  <Label className="text-xs">WhatsApp template</Label>
                  {templates.length > 0 ? (
                    <Select
                      aria-label="WhatsApp template"
                      value={row.action.template ?? ""}
                      onChange={(event) =>
                        updateAction(row.key, { type: "send_wa_template", template: event.target.value })
                      }
                    >
                      <option value="">{templatesLoading ? "Loading…" : "Select template…"}</option>
                      {templates.map((template) => (
                        <option key={template.id} value={template.name}>
                          {template.name} ({template.language})
                        </option>
                      ))}
                      {row.action.template &&
                        !templates.some((t) => t.name === row.action.template) && (
                          <option value={row.action.template}>{row.action.template} (saved)</option>
                        )}
                    </Select>
                  ) : (
                    <Input
                      aria-label="WhatsApp template name"
                      placeholder={templatesLoading ? "Loading templates…" : "template_name"}
                      value={row.action.template ?? ""}
                      onChange={(event) =>
                        updateAction(row.key, { type: "send_wa_template", template: event.target.value })
                      }
                    />
                  )}
                  {!templatesLoading && templates.length === 0 && (
                    <p className="text-xs text-muted-foreground">
                      No approved templates yet — sync them in Settings → Templates, or type a name.
                    </p>
                  )}
                </div>
              )}

              {row.action.type === "trigger_manychat_flow" && (
                <div className="space-y-1 sm:col-span-2">
                  <Label className="text-xs">ManyChat flow namespace</Label>
                  <Input
                    aria-label="ManyChat flow namespace"
                    placeholder="content…"
                    value={row.action.flow_ns ?? ""}
                    onChange={(event) =>
                      updateAction(row.key, {
                        type: "trigger_manychat_flow",
                        flow_ns: event.target.value,
                      })
                    }
                  />
                </div>
              )}

              {row.action.type === "add_tag" && (
                <div className="space-y-1 sm:col-span-2">
                  <Label className="text-xs">Customer tag</Label>
                  <Input
                    aria-label="Customer tag"
                    placeholder="vip"
                    value={row.action.tag ?? ""}
                    onChange={(event) =>
                      updateAction(row.key, { type: "add_tag", tag: event.target.value })
                    }
                  />
                </div>
              )}

              {row.action.type === "change_status" && (
                <div className="space-y-1 sm:col-span-2">
                  <Label className="text-xs">New order status</Label>
                  <Select
                    aria-label="Target order status"
                    value={row.action.status ?? "confirmed"}
                    onChange={(event) =>
                      updateAction(row.key, { type: "change_status", status: event.target.value })
                    }
                  >
                    {ORDER_STATUSES.map((status) => (
                      <option key={status} value={status}>
                        {ORDER_STATUS_LABELS[status]}
                      </option>
                    ))}
                  </Select>
                </div>
              )}

              {(row.action.type === "notify_team" || row.action.type === "create_task") && (
                <div className="space-y-1 sm:col-span-2">
                  <Label className="text-xs">Message</Label>
                  <Textarea
                    aria-label="Action message"
                    rows={2}
                    placeholder="What should the team see?"
                    value={row.action.message ?? ""}
                    onChange={(event) =>
                      updateAction(row.key, {
                        type: row.action.type as "notify_team" | "create_task",
                        message: event.target.value,
                      })
                    }
                  />
                </div>
              )}

              {row.action.type === "wait" && (
                <div className="space-y-1">
                  <Label className="text-xs">Wait (minutes)</Label>
                  <Input
                    aria-label="Wait minutes"
                    type="number"
                    min={1}
                    step={1}
                    value={row.action.minutes ?? 5}
                    onChange={(event) =>
                      updateAction(row.key, {
                        type: "wait",
                        minutes: event.target.value === "" ? undefined : Number(event.target.value),
                      })
                    }
                  />
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
