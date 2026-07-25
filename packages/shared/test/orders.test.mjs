// Unit tests for the order status machine (spec 4.5 / 6.2).
// Runs against the compiled output: `npm run build && npm test` in
// packages/shared (or `npm test --workspace=@fabble/shared` from the root).
import assert from "node:assert/strict";
import test from "node:test";

import {
  canTransitionOrderStatus,
  codCollectAmount,
  computeOrderTotals,
  maxDiscountFor,
  ORDER_STATUSES,
  ORDER_STATUS_TRANSITIONS,
  roundMoney,
  validateDiscount,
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

/* ------------------------------------------------------------------ *
 * Order money math.
 *
 * These cover the defect found in the foundation audit: `discount` was
 * validated only as ">= 0", never against the order's own value, so a
 * discount larger than the order produced a negative `total` -- which
 * `codCollectAmount` then passed straight through to the courier as the
 * amount the rider must collect. Every hop of that path is asserted here.
 * ------------------------------------------------------------------ */

test("computeOrderTotals sums line totals and applies fee/discount", () => {
  const totals = computeOrderTotals({ lineTotals: [1000, 500.5], shippingFee: 200, discount: 100 });
  assert.equal(totals.subtotal, 1500.5);
  assert.equal(totals.shippingFee, 200);
  assert.equal(totals.discount, 100);
  assert.equal(totals.total, 1600.5);
});

test("computeOrderTotals rounds to 2dp, matching numeric(12,2) columns", () => {
  const totals = computeOrderTotals({ lineTotals: [0.1, 0.2], shippingFee: 0, discount: 0 });
  assert.equal(totals.subtotal, 0.3, "0.1 + 0.2 must not leak float error into the money column");
  assert.equal(totals.total, 0.3);
});

test("computeOrderTotals handles an empty order", () => {
  const totals = computeOrderTotals({ lineTotals: [], shippingFee: 0, discount: 0 });
  assert.equal(totals.subtotal, 0);
  assert.equal(totals.total, 0);
});

test("roundMoney rounds to 2dp", () => {
  assert.equal(roundMoney(10.005), 10.01);
  assert.equal(roundMoney(10.004), 10);
});

test("maxDiscountFor allows wiping out goods AND shipping, but no further", () => {
  assert.equal(maxDiscountFor(1000, 200), 1200);
  assert.equal(maxDiscountFor(0, 0), 0);
});

test("validateDiscount accepts a discount up to the full order value", () => {
  assert.equal(validateDiscount(0, 1000, 200), null);
  assert.equal(validateDiscount(500, 1000, 200), null);
  assert.equal(validateDiscount(1200, 1000, 200), null, "a 100%-off order is legal, total becomes 0");
});

test("validateDiscount rejects a discount that would make the total negative", () => {
  const reason = validateDiscount(1200.01, 1000, 200);
  assert.ok(reason, "a discount exceeding the order value must be rejected");
  assert.match(reason, /cannot exceed the order value/);
});

test("validateDiscount rejects negative and non-finite discounts", () => {
  assert.ok(validateDiscount(-1, 1000, 200));
  assert.ok(validateDiscount(Number.NaN, 1000, 200));
  assert.ok(validateDiscount(Number.POSITIVE_INFINITY, 1000, 200));
});

test("a fully-discounted order settles at exactly zero, never a negative", () => {
  const totals = computeOrderTotals({ lineTotals: [1000], shippingFee: 200, discount: 1200 });
  assert.equal(validateDiscount(1200, totals.subtotal, 200), null);
  assert.equal(totals.total, 0);
});

test("codCollectAmount returns the total for a COD order", () => {
  assert.equal(codCollectAmount({ total: 1500.5, payment_method: "cod" }), 1500.5);
});

test("codCollectAmount returns 0 for every already-paid method", () => {
  for (const method of ["bank_transfer", "card", "easypaisa", "jazzcash"]) {
    assert.equal(codCollectAmount({ total: 1500, payment_method: method }), 0, `${method} must not be collected again`);
  }
});

test("codCollectAmount coerces the numeric-as-string totals Supabase returns", () => {
  assert.equal(codCollectAmount({ total: "1500.50", payment_method: "cod" }), 1500.5);
});

test("codCollectAmount treats a null total as 0", () => {
  assert.equal(codCollectAmount({ total: null, payment_method: "cod" }), 0);
});

test("codCollectAmount NEVER returns a negative -- the courier boundary clamp", () => {
  // Defence in depth: validateDiscount should already have made this
  // unreachable, but a legacy row written before that validation existed
  // must still never ask a rider to collect a negative amount.
  assert.equal(codCollectAmount({ total: -97999, payment_method: "cod" }), 0);
  assert.equal(codCollectAmount({ total: "-0.01", payment_method: "cod" }), 0);
});
