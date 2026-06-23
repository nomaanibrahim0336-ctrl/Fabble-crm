// Unit tests for the order status machine (spec 4.5 / 6.2).
// Runs against the compiled output: `npm run build && npm test` in
// packages/shared (or `npm test --workspace=@fabble/shared` from the root).
import assert from "node:assert/strict";
import test from "node:test";

import {
  canTransitionOrderStatus,
  ORDER_STATUSES,
  ORDER_STATUS_TRANSITIONS,
} from "../dist/orders.js";

test("allows every documented forward transition", () => {
  for (const from of ORDER_STATUSES) {
    for (const to of ORDER_STATUS_TRANSITIONS[from]) {
      assert.equal(canTransitionOrderStatus(from, to), true, `${from} -> ${to} should be legal`);
    }
  }
});

test("rejects skipping straight from new to booked", () => {
  assert.equal(canTransitionOrderStatus("new", "booked"), false);
});

test("rejects moving backwards (packed -> confirmed)", () => {
  assert.equal(canTransitionOrderStatus("packed", "confirmed"), false);
});

test("terminal statuses (cancelled, refunded) have no legal transitions out", () => {
  assert.deepEqual(canTransitionOrderStatus("cancelled", "new"), false);
  assert.deepEqual(ORDER_STATUS_TRANSITIONS.cancelled, []);
  assert.deepEqual(ORDER_STATUS_TRANSITIONS.refunded, []);
});

test("every status appears as a key in the transition table", () => {
  for (const status of ORDER_STATUSES) {
    assert.ok(status in ORDER_STATUS_TRANSITIONS, `${status} missing from ORDER_STATUS_TRANSITIONS`);
  }
});

test("delivered and returned both eventually reach refunded", () => {
  assert.ok(canTransitionOrderStatus("delivered", "refunded"));
  assert.ok(canTransitionOrderStatus("returned", "refunded"));
});

test("unknown 'from' status is treated as having no legal transitions", () => {
  assert.equal(canTransitionOrderStatus("not_a_real_status", "new"), false);
});
