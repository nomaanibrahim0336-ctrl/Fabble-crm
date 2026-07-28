/**
 * Automations engine types and pure helpers (spec 4.9 / 6.8).
 *
 * `automation_rules` rows are `{ trigger, conditions, actions }`:
 *  - `trigger` — one of {@link AUTOMATION_TRIGGERS}, matched against the
 *    event that fired the engine.
 *  - `conditions` — a flat jsonb object matched against the trigger's
 *    {@link AutomationContext} by {@link matchesAutomationConditions}.
 *  - `actions` — an ordered array of {@link AutomationAction}, executed in
 *    sequence by the worker; `wait` pauses and resumes via a delayed job.
 */

import {
  ORDER_CHANNEL_LABELS,
  ORDER_CHANNELS,
  ORDER_STATUS_LABELS,
  ORDER_STATUSES,
  PAYMENT_METHOD_LABELS,
  PAYMENT_METHODS,
  type OrderStatus,
} from "./orders";
import { COURIER_LABELS, COURIERS } from "./shipments";

/** Events the automation engine can react to (spec 6.8 recipes 1-7). */
export const AUTOMATION_TRIGGERS = [
  "order.created",
  "order.confirmed",
  "order.no_confirmation_24h",
  "shipment.booked",
  "shipment.out_for_delivery",
  "shipment.delivered",
  "shipment.failed_attempt",
  "cart.abandoned",
] as const;

export type AutomationTrigger = (typeof AUTOMATION_TRIGGERS)[number];

export const AUTOMATION_TRIGGER_LABELS: Record<AutomationTrigger, string> = {
  "order.created": "Order created",
  "order.confirmed": "Order confirmed",
  "order.no_confirmation_24h": "No confirmation within 24h",
  "shipment.booked": "Shipment booked",
  "shipment.out_for_delivery": "Out for delivery",
  "shipment.delivered": "Delivered",
  "shipment.failed_attempt": "Delivery failed attempt",
  "cart.abandoned": "Cart abandoned",
};

/** Action types a rule's `actions` array can contain. */
export const AUTOMATION_ACTION_TYPES = [
  "send_wa_template",
  "trigger_manychat_flow",
  "add_tag",
  "change_status",
  "notify_team",
  "create_task",
  "wait",
] as const;

export type AutomationActionType = (typeof AUTOMATION_ACTION_TYPES)[number];

export const AUTOMATION_ACTION_LABELS: Record<AutomationActionType, string> = {
  send_wa_template: "Send WhatsApp template",
  trigger_manychat_flow: "Trigger ManyChat flow",
  add_tag: "Add customer tag",
  change_status: "Change order status",
  notify_team: "Notify team",
  create_task: "Create team task",
  wait: "Wait",
};

/** One step of a rule's `actions` array. Shape depends on `type`. */
export interface AutomationAction {
  type: AutomationActionType;
  /** `send_wa_template` — name of the `wa_templates` row to send. */
  template?: string;
  /** `trigger_manychat_flow` — ManyChat flow namespace (`content...`). */
  flow_ns?: string;
  /** `add_tag` — tag to append to `customers.tags`. */
  tag?: string;
  /** `change_status` — target `orders.status`. */
  status?: string;
  /** `notify_team` / `create_task` — message text. */
  message?: string;
  /** `wait` — minutes to delay before continuing with the next action. */
  minutes?: number;
}

/**
 * Flat key/value context built from the triggering order/shipment/customer,
 * matched against a rule's `conditions` and used to fill template variables.
 * Always includes `channel`, `status`, `customer_id`, `phone` when known.
 */
export type AutomationContext = Record<string, string | number | boolean | null>;

/**
 * Matches a rule's `conditions` jsonb against the trigger context. `null`/
 * empty conditions always match. Two operators are supported per key:
 *  - `<field>`: exact equality (case-insensitive for strings).
 *  - `<field>_in`: value must be one of the given array (case-insensitive).
 */
export function matchesAutomationConditions(
  conditions: Record<string, unknown> | null | undefined,
  context: AutomationContext,
): boolean {
  if (!conditions) return true;

  for (const [key, expected] of Object.entries(conditions)) {
    if (key.endsWith("_in") && Array.isArray(expected)) {
      const field = key.slice(0, -"_in".length);
      const actual = context[field];
      const matches = expected.some((candidate) => valuesEqual(candidate, actual));
      if (!matches) return false;
      continue;
    }

    if (!valuesEqual(expected, context[key])) return false;
  }

  return true;
}

function valuesEqual(expected: unknown, actual: unknown): boolean {
  if (typeof expected === "string" && typeof actual === "string") {
    return expected.toLowerCase() === actual.toLowerCase();
  }
  // A rule's `conditions` jsonb is authored through a web form and can end
  // up storing a numeric-looking value as a string (e.g. {"total": "1999"})
  // while the real trigger context supplies a genuine number
  // (order.total === 1999) -- without this coercion the condition silently
  // never matches and the rule quietly never fires, with no error anywhere.
  if (
    (typeof expected === "number" && typeof actual === "string") ||
    (typeof expected === "string" && typeof actual === "number")
  ) {
    const expectedNum = Number(expected);
    const actualNum = Number(actual);
    if (!Number.isNaN(expectedNum) && !Number.isNaN(actualNum)) {
      return expectedNum === actualNum;
    }
  }
  return expected === actual;
}

/**
 * Ordered list of context fields used to fill `{{1}}`, `{{2}}`, ... template
 * placeholders — the n-th variable maps to the n-th field present in the
 * context. Templates with more variables than available fields get empty
 * strings for the remainder.
 */
export const AUTOMATION_TEMPLATE_VARIABLE_FIELDS = [
  "customer_name",
  "order_number",
  "total",
  "cn_number",
  "courier",
  "tracking_url",
  "shipping_city",
] as const;

/** Builds `{{n}}` body parameters for a WhatsApp template from the trigger context. */
export function buildTemplateBodyParameters(
  variables: string[] | null | undefined,
  context: AutomationContext,
): { type: "text"; text: string }[] {
  const count = variables?.length ?? 0;
  const params: { type: "text"; text: string }[] = [];
  for (let i = 0; i < count; i++) {
    const field = AUTOMATION_TEMPLATE_VARIABLE_FIELDS[i];
    const value = field ? context[field] : null;
    params.push({ type: "text", text: value == null ? "" : String(value) });
  }
  return params;
}

/* ------------------------------------------------------------------ *
 * Visual builder helpers — condition field catalog, row serialize,
 * action sanitize/validate, and human-readable summaries for the UI.
 * ------------------------------------------------------------------ */

export type AutomationConditionFieldKind = "enum" | "text" | "number";

export interface AutomationConditionFieldDef {
  key: string;
  label: string;
  kind: AutomationConditionFieldKind;
  /** Allowed values when `kind === "enum"`. */
  options?: readonly string[];
  optionLabels?: Record<string, string>;
}

/** Context fields the visual builder exposes for rule conditions. */
export const AUTOMATION_CONDITION_FIELDS: readonly AutomationConditionFieldDef[] = [
  {
    key: "payment_method",
    label: "Payment method",
    kind: "enum",
    options: PAYMENT_METHODS,
    optionLabels: PAYMENT_METHOD_LABELS,
  },
  {
    key: "channel",
    label: "Channel",
    kind: "enum",
    options: ORDER_CHANNELS,
    optionLabels: ORDER_CHANNEL_LABELS,
  },
  {
    key: "status",
    label: "Order status",
    kind: "enum",
    options: ORDER_STATUSES,
    optionLabels: ORDER_STATUS_LABELS,
  },
  {
    key: "shipping_city",
    label: "Shipping city",
    kind: "text",
  },
  {
    key: "courier",
    label: "Courier",
    kind: "enum",
    options: COURIERS,
    optionLabels: COURIER_LABELS,
  },
  {
    key: "total",
    label: "Order total",
    kind: "number",
  },
];

const CONDITION_FIELD_BY_KEY = new Map(
  AUTOMATION_CONDITION_FIELDS.map((field) => [field.key, field] as const),
);

export function getAutomationConditionField(key: string): AutomationConditionFieldDef | undefined {
  return CONDITION_FIELD_BY_KEY.get(key);
}

/** One editable condition row in the visual builder (maps to conditions jsonb). */
export interface AutomationConditionRow {
  field: string;
  operator: "eq" | "in";
  /** Exact-match value (`operator === "eq"`). */
  value: string;
  /** One-of values (`operator === "in"`). */
  values: string[];
}

/** Parses stored `conditions` jsonb into visual builder rows. */
export function parseAutomationConditions(
  conditions: Record<string, unknown> | null | undefined,
): AutomationConditionRow[] {
  if (!conditions) return [];

  const rows: AutomationConditionRow[] = [];
  for (const [key, expected] of Object.entries(conditions)) {
    if (key.endsWith("_in") && Array.isArray(expected)) {
      rows.push({
        field: key.slice(0, -"_in".length),
        operator: "in",
        value: "",
        values: expected.map((item) => String(item)),
      });
      continue;
    }
    rows.push({
      field: key,
      operator: "eq",
      value: expected == null ? "" : String(expected),
      values: [],
    });
  }
  return rows;
}

/**
 * Serializes visual builder rows back to `conditions` jsonb.
 * Empty / incomplete rows are skipped. Returns `null` when nothing remains.
 */
export function serializeAutomationConditions(
  rows: readonly AutomationConditionRow[],
): Record<string, unknown> | null {
  const conditions: Record<string, unknown> = {};

  for (const row of rows) {
    const field = row.field.trim();
    if (!field) continue;
    const def = getAutomationConditionField(field);

    if (row.operator === "in") {
      const values = row.values.map((v) => v.trim()).filter(Boolean);
      if (values.length === 0) continue;
      conditions[`${field}_in`] =
        def?.kind === "number"
          ? values.map((v) => {
              const n = Number(v);
              return Number.isNaN(n) ? v : n;
            })
          : values;
      continue;
    }

    const raw = row.value.trim();
    if (!raw) continue;
    conditions[field] = def?.kind === "number" ? (Number.isNaN(Number(raw)) ? raw : Number(raw)) : raw;
  }

  return Object.keys(conditions).length === 0 ? null : conditions;
}

/** Strips irrelevant keys so stored actions stay typed and tidy. */
export function sanitizeAutomationAction(action: AutomationAction): AutomationAction {
  switch (action.type) {
    case "send_wa_template":
      return { type: action.type, template: action.template?.trim() || undefined };
    case "trigger_manychat_flow":
      return { type: action.type, flow_ns: action.flow_ns?.trim() || undefined };
    case "add_tag":
      return { type: action.type, tag: action.tag?.trim() || undefined };
    case "change_status":
      return { type: action.type, status: action.status?.trim() || undefined };
    case "notify_team":
    case "create_task":
      return { type: action.type, message: action.message?.trim() || undefined };
    case "wait": {
      const minutes =
        typeof action.minutes === "number" && Number.isFinite(action.minutes)
          ? Math.round(action.minutes)
          : undefined;
      return { type: action.type, minutes };
    }
    default:
      return { type: (action as AutomationAction).type };
  }
}

/** Returns a user-facing error for an invalid action, or `null` when valid. */
export function validateAutomationAction(action: AutomationAction): string | null {
  const clean = sanitizeAutomationAction(action);
  switch (clean.type) {
    case "send_wa_template":
      if (!clean.template) return "WhatsApp template name is required.";
      return null;
    case "trigger_manychat_flow":
      if (!clean.flow_ns) return "ManyChat flow namespace is required.";
      return null;
    case "add_tag":
      if (!clean.tag) return "Customer tag is required.";
      return null;
    case "change_status":
      if (!clean.status) return "Target order status is required.";
      if (!(ORDER_STATUSES as readonly string[]).includes(clean.status)) {
        return `Unknown order status '${clean.status}'.`;
      }
      return null;
    case "notify_team":
    case "create_task":
      return null;
    case "wait":
      if (clean.minutes == null || clean.minutes < 1) {
        return "Wait duration must be at least 1 minute.";
      }
      return null;
    default:
      return `Unknown action type '${(clean as { type: string }).type}'.`;
  }
}

/** Validates an ordered actions array; returns the first error or `null`. */
export function validateAutomationActions(actions: AutomationAction[] | null | undefined): string | null {
  if (!actions || actions.length === 0) return "Add at least one action.";
  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    if (!action) continue;
    const error = validateAutomationAction(action);
    if (error) return `Action ${i + 1}: ${error}`;
  }
  return null;
}

/** Short label for a condition row (rule cards / run summaries). */
export function summarizeAutomationCondition(row: AutomationConditionRow): string {
  const def = getAutomationConditionField(row.field);
  const fieldLabel = def?.label ?? row.field;
  const labelFor = (value: string) => def?.optionLabels?.[value] ?? value;

  if (row.operator === "in") {
    const values = row.values.map(labelFor).filter(Boolean);
    return values.length ? `${fieldLabel} is one of ${values.join(", ")}` : `${fieldLabel} is one of…`;
  }
  const valueLabel = labelFor(row.value);
  return valueLabel ? `${fieldLabel} is ${valueLabel}` : `${fieldLabel} is…`;
}

/** Human-readable summary of stored conditions jsonb. */
export function summarizeAutomationConditions(
  conditions: Record<string, unknown> | null | undefined,
): string {
  const rows = parseAutomationConditions(conditions);
  if (rows.length === 0) return "Any event";
  return rows.map(summarizeAutomationCondition).join(" · ");
}

/** Short label for one action (badges / lists). */
export function summarizeAutomationAction(action: AutomationAction): string {
  const label = AUTOMATION_ACTION_LABELS[action.type] ?? action.type;
  switch (action.type) {
    case "send_wa_template":
      return action.template ? `${label}: ${action.template}` : label;
    case "trigger_manychat_flow":
      return action.flow_ns ? `${label}: ${action.flow_ns}` : label;
    case "add_tag":
      return action.tag ? `${label}: ${action.tag}` : label;
    case "change_status": {
      const statusLabel =
        action.status && (ORDER_STATUSES as readonly string[]).includes(action.status)
          ? ORDER_STATUS_LABELS[action.status as OrderStatus]
          : action.status;
      return statusLabel ? `${label}: ${statusLabel}` : label;
    }
    case "notify_team":
    case "create_task":
      return action.message ? `${label}: ${action.message}` : label;
    case "wait":
      return action.minutes != null ? `Wait ${action.minutes} min` : label;
    default:
      return label;
  }
}
