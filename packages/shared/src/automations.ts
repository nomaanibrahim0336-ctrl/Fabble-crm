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

/** How a rule decides *when* it may run (in addition to its event trigger). */
export const AUTOMATION_SCHEDULE_MODES = ["event", "hourly", "daily"] as const;
export type AutomationScheduleMode = (typeof AUTOMATION_SCHEDULE_MODES)[number];

export const AUTOMATION_SCHEDULE_MODE_LABELS: Record<AutomationScheduleMode, string> = {
  event: "Event (immediate)",
  hourly: "Hourly",
  daily: "Daily",
};

/** Allowed Automation Clock scanner intervals (minutes). */
export const AUTOMATION_CLOCK_INTERVAL_MINUTES = [5, 10, 15, 30, 60] as const;
export type AutomationClockIntervalMinutes = (typeof AUTOMATION_CLOCK_INTERVAL_MINUTES)[number];

/**
 * Allowed data-sync intervals (minutes) for Courier / Inbox / Meta.
 * Longer than scanner intervals so ops can pick 15m → daily without redeploy.
 */
export const AUTOMATION_SYNC_INTERVAL_MINUTES = [15, 30, 60, 180, 360, 720, 1440] as const;
export type AutomationSyncIntervalMinutes = (typeof AUTOMATION_SYNC_INTERVAL_MINUTES)[number];

/**
 * Sync cadence modes (reusable pattern for all data-sync sources).
 * - `interval` — BullMQ cron from `*_sync_minutes`
 * - `always_live` — no idle cron; fire only on relevant activity
 */
export const AUTOMATION_SYNC_MODES = ["interval", "always_live"] as const;
export type AutomationSyncMode = (typeof AUTOMATION_SYNC_MODES)[number];

/** Default for new always-live sources (inbox / courier / shopify). */
export const DEFAULT_AUTOMATION_SYNC_MODE: AutomationSyncMode = "always_live";

/** Debounce window for activity-triggered sync jobs (ms). */
export const SYNC_ACTIVITY_DEBOUNCE_MS = 30_000;

/** @deprecated Use {@link SYNC_ACTIVITY_DEBOUNCE_MS}. */
export const INBOX_SYNC_ACTIVITY_DEBOUNCE_MS = SYNC_ACTIVITY_DEBOUNCE_MS;

/** Why an always-live / catch-up sync job was enqueued. */
export type SyncActivityReason = "activity" | "manual" | "interval";

/** Default Meta insights pull times (local clock, twice daily). */
export const DEFAULT_META_INSIGHTS_TIME_1 = "09:00";
export const DEFAULT_META_INSIGHTS_TIME_2 = "21:00";

const HH_MM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidHhMm(value: string | null | undefined): boolean {
  return typeof value === "string" && HH_MM_RE.test(value);
}

export interface AutomationScheduleFields {
  schedule_mode: AutomationScheduleMode;
  schedule_time: string | null;
  timezone: string;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  description?: string | null;
}

/**
 * Validates schedule fields for create/update. Returns a user-facing error or null.
 * Hourly/daily require `schedule_time`. Active-hours require both ends or neither.
 */
export function validateAutomationSchedule(fields: {
  schedule_mode: AutomationScheduleMode;
  schedule_time?: string | null;
  timezone?: string | null;
  quiet_hours_start?: string | null;
  quiet_hours_end?: string | null;
}): string | null {
  if (!(AUTOMATION_SCHEDULE_MODES as readonly string[]).includes(fields.schedule_mode)) {
    return "Unknown schedule mode.";
  }
  const tz = (fields.timezone ?? "").trim();
  if (!tz) return "Timezone is required.";

  if (fields.schedule_mode === "hourly" || fields.schedule_mode === "daily") {
    if (!isValidHhMm(fields.schedule_time ?? null)) {
      return "Schedule time must be HH:MM (24-hour) for hourly/daily modes.";
    }
  } else if (fields.schedule_time != null && fields.schedule_time !== "" && !isValidHhMm(fields.schedule_time)) {
    return "Schedule time must be HH:MM (24-hour) when set.";
  }

  const qs = fields.quiet_hours_start?.trim() || null;
  const qe = fields.quiet_hours_end?.trim() || null;
  if ((qs && !qe) || (!qs && qe)) {
    return "Active hours require both start and end times.";
  }
  if (qs && !isValidHhMm(qs)) return "Active hours start must be HH:MM.";
  if (qe && !isValidHhMm(qe)) return "Active hours end must be HH:MM.";
  return null;
}

/** Local date/time parts in a given IANA timezone. */
export function zonedDateTimeParts(
  date: Date,
  timeZone: string,
): { year: number; month: number; day: number; hour: number; minute: number; hhmm: string } {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(date).filter((p) => p.type !== "literal").map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  return {
    year,
    month,
    day,
    hour,
    minute,
    hhmm: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  };
}

/**
 * True when `now` is inside the active-hours window [start, end) in `timeZone`.
 * Overnight windows (e.g. 22:00–06:00) are supported. Missing ends ⇒ always active.
 */
export function isWithinActiveHours(
  now: Date,
  quietHoursStart: string | null | undefined,
  quietHoursEnd: string | null | undefined,
  timeZone: string,
): boolean {
  if (!quietHoursStart || !quietHoursEnd) return true;
  if (!isValidHhMm(quietHoursStart) || !isValidHhMm(quietHoursEnd)) return true;
  const { hhmm } = zonedDateTimeParts(now, timeZone);
  const cur = hhmmToMinutes(hhmm);
  const start = hhmmToMinutes(quietHoursStart);
  const end = hhmmToMinutes(quietHoursEnd);
  if (start === end) return true;
  if (start < end) return cur >= start && cur < end;
  // Overnight: e.g. 22:00–06:00
  return cur >= start || cur < end;
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/** Whether a scheduled rule is due at `now` for its mode/time/timezone. */
export function isScheduleDueAt(
  mode: AutomationScheduleMode,
  scheduleTime: string | null | undefined,
  timeZone: string,
  now: Date = new Date(),
): boolean {
  if (mode === "event" || !isValidHhMm(scheduleTime ?? null)) return false;
  const local = zonedDateTimeParts(now, timeZone || "UTC");
  const [sh, sm] = (scheduleTime as string).split(":").map(Number);
  if (mode === "hourly") return local.minute === sm;
  return local.hour === sh && local.minute === sm;
}

/** Stable slot key for schedule-firings dedupe, e.g. `2026-08-02T09:00` or `2026-08-02T14` (hourly). */
export function scheduleSlotKey(
  mode: AutomationScheduleMode,
  scheduleTime: string,
  timeZone: string,
  now: Date = new Date(),
): string {
  const local = zonedDateTimeParts(now, timeZone || "UTC");
  const date = `${local.year}-${String(local.month).padStart(2, "0")}-${String(local.day).padStart(2, "0")}`;
  if (mode === "hourly") {
    return `${date}T${String(local.hour).padStart(2, "0")}`;
  }
  return `${date}T${scheduleTime}`;
}

/**
 * Maps clock / sync interval minutes to a BullMQ cron pattern.
 * Supports scanner values (5–60) and sync values (15 → 1440).
 */
export function minutesToCronPattern(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "0 * * * *";
  if (minutes < 60) {
    if (60 % minutes === 0) return `*/${minutes} * * * *`;
    return "0 * * * *";
  }
  if (minutes === 60) return "0 * * * *";
  if (minutes === 1440) return "0 0 * * *";
  const hours = minutes / 60;
  if (Number.isInteger(hours) && hours > 0 && hours < 24 && 24 % hours === 0) {
    return `0 */${hours} * * *`;
  }
  return "0 * * * *";
}

/** Human label for sync/scanner interval selects. */
export function formatClockIntervalLabel(minutes: number): string {
  if (minutes < 60) return `Every ${minutes} minutes`;
  if (minutes === 60) return "Every hour";
  if (minutes === 1440) return "Every day";
  return `Every ${minutes / 60} hours`;
}

export function isAutomationSyncIntervalMinutes(value: unknown): value is AutomationSyncIntervalMinutes {
  return (
    typeof value === "number" &&
    (AUTOMATION_SYNC_INTERVAL_MINUTES as readonly number[]).includes(value)
  );
}

/**
 * Builds a UTC cron `m h * * *` for a daily local HH:MM in `timeZone`.
 * Uses today's offset approximation via Intl (good for PKT/UTC fixed offsets).
 */
export function dailyLocalTimeToUtcCron(hhmm: string, timeZone: string, now: Date = new Date()): string {
  if (!isValidHhMm(hhmm)) return "0 17 * * *";
  const [targetH, targetM] = hhmm.split(":").map(Number);
  // Probe: find UTC hour/minute that maps to target local time by scanning 24h from next UTC midnight-ish.
  for (let offsetMin = 0; offsetMin < 24 * 60; offsetMin++) {
    const probe = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0) + offsetMin * 60_000);
    const local = zonedDateTimeParts(probe, timeZone || "UTC");
    if (local.hour === targetH && local.minute === targetM) {
      return `${probe.getUTCMinutes()} ${probe.getUTCHours()} * * *`;
    }
  }
  return `${targetM} ${targetH} * * *`;
}

export interface AutomationClockSettings {
  id: boolean;
  no_confirmation_scan_minutes: AutomationClockIntervalMinutes | number;
  abandoned_cart_scan_minutes: AutomationClockIntervalMinutes | number;
  fulfillment_sweep_minutes: AutomationClockIntervalMinutes | number;
  stranded_webhook_sweep_minutes: AutomationClockIntervalMinutes | number;
  daily_summary_time: string;
  daily_summary_timezone: string;
  schedule_tick_enabled: boolean;
  /**
   * Courier poll mode: `always_live` fires on book / courier webhook activity;
   * `interval` uses `courier_poll_minutes`.
   */
  courier_sync_mode: AutomationSyncMode;
  /** Courier tracking poll cadence (PostEx / Leopards) when interval mode. */
  courier_poll_minutes: AutomationSyncIntervalMinutes | number;
  /**
   * @deprecated Meta insights use `meta_insights_time_1` / `meta_insights_time_2`.
   * Kept for backward-compatible rows until fully migrated.
   */
  meta_insights_minutes: AutomationSyncIntervalMinutes | number;
  /** First daily Meta Ads insights pull (local HH:MM). */
  meta_insights_time_1: string;
  /** Second daily Meta Ads insights pull (local HH:MM). */
  meta_insights_time_2: string;
  /** IANA timezone for meta_insights_time_1/2. */
  meta_insights_timezone: string;
  /**
   * Shopify catch-up mode: `always_live` fires on webhook activity;
   * `interval` uses nightly `shopify_reconcile_time`.
   */
  shopify_sync_mode: AutomationSyncMode;
  /** Local HH:MM for Shopify nightly reconcile-scan (interval mode). */
  shopify_reconcile_time: string;
  /** IANA timezone for shopify_reconcile_time. */
  shopify_reconcile_timezone: string;
  /**
   * Inbox catch-up mode: `always_live` fires on message receive/send;
   * `interval` uses `inbox_sync_minutes` cron.
   */
  inbox_sync_mode: AutomationSyncMode;
  /** Inbox (WhatsApp/ManyChat) stranded webhook catch-up cadence (interval mode). */
  inbox_sync_minutes: AutomationSyncIntervalMinutes | number;
  updated_at?: string;
  updated_by?: string | null;
}

export const DEFAULT_AUTOMATION_CLOCK_SETTINGS: Omit<AutomationClockSettings, "id" | "updated_at" | "updated_by"> = {
  no_confirmation_scan_minutes: 60,
  abandoned_cart_scan_minutes: 30,
  fulfillment_sweep_minutes: 15,
  stranded_webhook_sweep_minutes: 10,
  daily_summary_time: "17:00",
  daily_summary_timezone: "UTC",
  schedule_tick_enabled: true,
  courier_sync_mode: DEFAULT_AUTOMATION_SYNC_MODE,
  courier_poll_minutes: 180,
  meta_insights_minutes: 720,
  meta_insights_time_1: DEFAULT_META_INSIGHTS_TIME_1,
  meta_insights_time_2: DEFAULT_META_INSIGHTS_TIME_2,
  meta_insights_timezone: "UTC",
  shopify_sync_mode: DEFAULT_AUTOMATION_SYNC_MODE,
  shopify_reconcile_time: "02:00",
  shopify_reconcile_timezone: "UTC",
  inbox_sync_mode: DEFAULT_AUTOMATION_SYNC_MODE,
  inbox_sync_minutes: 15,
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
