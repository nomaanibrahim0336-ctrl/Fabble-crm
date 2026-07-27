import assert from "node:assert/strict";
import test from "node:test";

import { normalizePostExOrderStatus, normalizePostExStatus } from "../dist/shipments.js";

test("normalizePostExOrderStatus maps portal cancellation label to cancelled", () => {
  assert.equal(normalizePostExOrderStatus("Un-Assigned By Me"), "cancelled");
  assert.equal(normalizePostExOrderStatus("Cancelled"), "cancelled");
});

test("normalizePostExStatus maps cancellation message text to cancelled", () => {
  assert.equal(normalizePostExStatus("Un-Assigned By Me"), "cancelled");
});
