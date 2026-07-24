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
