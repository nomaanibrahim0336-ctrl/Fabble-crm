import assert from "node:assert/strict";
import test from "node:test";

import { normalizePostExOrderStatus, normalizePostExStatus, resolveLeopardsStatus, resolvePostExStatus } from "../dist/shipments.js";

test("normalizePostExOrderStatus maps portal cancellation label to cancelled", () => {
  assert.equal(normalizePostExOrderStatus("Un-Assigned By Me"), "cancelled");
  assert.equal(normalizePostExOrderStatus("Cancelled"), "cancelled");
});

test("normalizePostExStatus maps cancellation message text to cancelled", () => {
  assert.equal(normalizePostExStatus("Un-Assigned By Me"), "cancelled");
});

test("Leopards codes and descriptions preserve delivered and return outcomes", () => {
  assert.equal(resolveLeopardsStatus(" DV "), "delivered");
  assert.equal(resolveLeopardsStatus("DR"), "returned");
  assert.equal(resolveLeopardsStatus("Delivered to Vendor"), "returned");
  assert.equal(resolveLeopardsStatus("Out for delivery"), "out_for_delivery");
  assert.equal(resolveLeopardsStatus("not a known status"), null);
});

test("PostEx recognizes event codes, reason text and order status vocabulary", () => {
  assert.equal(resolvePostExStatus("anything", "0005"), "delivered");
  assert.equal(resolvePostExStatus("Attempt Made: Customer unavailable"), "failed_attempt");
  assert.equal(resolvePostExStatus("Out for delivery"), "out_for_delivery");
  assert.equal(resolvePostExStatus("At Merchant's Warehouse"), "booked");
  assert.equal(resolvePostExStatus("unknown courier message"), null);
});
