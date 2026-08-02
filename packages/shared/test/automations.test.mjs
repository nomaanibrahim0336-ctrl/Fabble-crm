// Unit tests for automations visual-builder helpers (spec 4.9 / 6.8).
import assert from "node:assert/strict";
import test from "node:test";

import {
  formatClockIntervalLabel,
  isScheduleDueAt,
  isWithinActiveHours,
  minutesToCronPattern,
  parseAutomationConditions,
  sanitizeAutomationAction,
  scheduleSlotKey,
  serializeAutomationConditions,
  summarizeAutomationAction,
  summarizeAutomationConditions,
  validateAutomationAction,
  validateAutomationActions,
  validateAutomationSchedule,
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

test("validateAutomationSchedule requires time for hourly/daily", () => {
  assert.equal(
    validateAutomationSchedule({
      schedule_mode: "daily",
      schedule_time: "09:00",
      timezone: "Asia/Karachi",
    }),
    null,
  );
  assert.match(
    validateAutomationSchedule({
      schedule_mode: "hourly",
      schedule_time: null,
      timezone: "Asia/Karachi",
    }) ?? "",
    /HH:MM/,
  );
  assert.match(
    validateAutomationSchedule({
      schedule_mode: "event",
      timezone: "Asia/Karachi",
      quiet_hours_start: "09:00",
      quiet_hours_end: null,
    }) ?? "",
    /both start and end/,
  );
});

test("active hours and schedule due helpers", () => {
  // Fixed UTC instant: 2026-08-02 04:00 UTC = 09:00 Asia/Karachi (UTC+5)
  const at0900Pkt = new Date("2026-08-02T04:00:00.000Z");
  assert.equal(isWithinActiveHours(at0900Pkt, "08:00", "18:00", "Asia/Karachi"), true);
  assert.equal(isWithinActiveHours(at0900Pkt, "10:00", "18:00", "Asia/Karachi"), false);
  assert.equal(isScheduleDueAt("daily", "09:00", "Asia/Karachi", at0900Pkt), true);
  assert.equal(isScheduleDueAt("hourly", "00:00", "Asia/Karachi", at0900Pkt), true);
  assert.equal(scheduleSlotKey("daily", "09:00", "Asia/Karachi", at0900Pkt), "2026-08-02T09:00");
  assert.equal(minutesToCronPattern(15), "*/15 * * * *");
  assert.equal(minutesToCronPattern(60), "0 * * * *");
  assert.equal(minutesToCronPattern(180), "0 */3 * * *");
  assert.equal(minutesToCronPattern(360), "0 */6 * * *");
  assert.equal(minutesToCronPattern(720), "0 */12 * * *");
  assert.equal(minutesToCronPattern(1440), "0 0 * * *");
  assert.equal(formatClockIntervalLabel(15), "Every 15 minutes");
  assert.equal(formatClockIntervalLabel(60), "Every hour");
  assert.equal(formatClockIntervalLabel(180), "Every 3 hours");
  assert.equal(formatClockIntervalLabel(1440), "Every day");
});
