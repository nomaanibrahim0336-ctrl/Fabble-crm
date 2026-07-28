// Unit tests for automations visual-builder helpers (spec 4.9 / 6.8).
import assert from "node:assert/strict";
import test from "node:test";

import {
  parseAutomationConditions,
  sanitizeAutomationAction,
  serializeAutomationConditions,
  summarizeAutomationAction,
  summarizeAutomationConditions,
  validateAutomationAction,
  validateAutomationActions,
} from "../dist/automations.js";

test("parseAutomationConditions maps exact and _in keys", () => {
  const rows = parseAutomationConditions({
    payment_method: "cod",
    shipping_city_in: ["Karachi", "Lahore"],
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    field: "payment_method",
    operator: "eq",
    value: "cod",
    values: [],
  });
  assert.deepEqual(rows[1], {
    field: "shipping_city",
    operator: "in",
    value: "",
    values: ["Karachi", "Lahore"],
  });
});

test("serializeAutomationConditions round-trips and drops empties", () => {
  const conditions = serializeAutomationConditions([
    { field: "payment_method", operator: "eq", value: "cod", values: [] },
    { field: "shipping_city", operator: "in", value: "", values: ["Karachi", ""] },
    { field: "channel", operator: "eq", value: "  ", values: [] },
    { field: "total", operator: "eq", value: "1999", values: [] },
  ]);
  assert.deepEqual(conditions, {
    payment_method: "cod",
    shipping_city_in: ["Karachi"],
    total: 1999,
  });
  assert.equal(serializeAutomationConditions([]), null);
});

test("sanitize + validate enforce required action fields", () => {
  assert.match(validateAutomationAction({ type: "send_wa_template" }) ?? "", /template/i);
  assert.equal(
    validateAutomationAction({ type: "send_wa_template", template: "order_confirm" }),
    null,
  );
  assert.match(validateAutomationAction({ type: "wait", minutes: 0 }) ?? "", /minute/i);
  assert.equal(validateAutomationAction({ type: "wait", minutes: 5 }), null);
  assert.deepEqual(sanitizeAutomationAction({ type: "add_tag", tag: " vip ", template: "x" }), {
    type: "add_tag",
    tag: "vip",
  });
  assert.match(validateAutomationActions([]) ?? "", /at least one/i);
});

test("summaries are human-readable", () => {
  assert.equal(
    summarizeAutomationConditions({ payment_method: "cod" }),
    "Payment method is Cash on Delivery",
  );
  assert.equal(summarizeAutomationConditions(null), "Any event");
  assert.equal(
    summarizeAutomationAction({ type: "wait", minutes: 120 }),
    "Wait 120 min",
  );
});
