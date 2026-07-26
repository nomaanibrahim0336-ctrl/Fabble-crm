// Bounds on values that become a physical, non-cancellable courier
// consignment. Runs against the compiled output: `npm run build && npm test`
// in packages/shared.
import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_COD_AMOUNT,
  MAX_PIECES,
  MAX_WEIGHT_GRAMS,
  validateCodAmount,
  validatePieces,
  validateWeightGrams,
} from "../dist/shipments.js";

test("validatePieces rejects a fractional count", () => {
  // The real gap: /api/orders/:id/book-courier accepted any positive number,
  // so 2.7 pieces reached the courier while /api/shipments rejected it.
  assert.match(validatePieces(2.7), /whole number/);
});

test("validatePieces rejects zero and negatives", () => {
  assert.ok(validatePieces(0));
  assert.ok(validatePieces(-1));
});

test("validatePieces rejects a count above the cap", () => {
  assert.equal(validatePieces(MAX_PIECES), null);
  assert.match(validatePieces(MAX_PIECES + 1), /cannot exceed/);
  assert.match(validatePieces(1e9), /cannot exceed/);
});

test("validatePieces accepts an omitted value (the route defaults it to 1)", () => {
  assert.equal(validatePieces(undefined), null);
  assert.equal(validatePieces(null), null);
});

test("validatePieces rejects a non-number", () => {
  assert.ok(validatePieces("3"));
  assert.ok(validatePieces(NaN));
  assert.ok(validatePieces(Infinity));
});

test("validateCodAmount caps the rider's collect amount", () => {
  // Without a ceiling any agent-role user could set a courier's
  // collect-on-delivery to an arbitrary figure.
  assert.equal(validateCodAmount(MAX_COD_AMOUNT), null);
  assert.match(validateCodAmount(MAX_COD_AMOUNT + 1), /cannot exceed/);
  assert.match(validateCodAmount(999999999999), /cannot exceed/);
});

test("validateCodAmount allows zero (a prepaid order collects nothing)", () => {
  assert.equal(validateCodAmount(0), null);
});

test("validateCodAmount rejects negatives, NaN and Infinity", () => {
  assert.ok(validateCodAmount(-1));
  assert.ok(validateCodAmount(NaN));
  assert.ok(validateCodAmount(Infinity));
});

test("validateWeightGrams caps at the courier per-parcel limit", () => {
  assert.equal(validateWeightGrams(MAX_WEIGHT_GRAMS), null);
  assert.match(validateWeightGrams(MAX_WEIGHT_GRAMS + 1), /cannot exceed/);
});

test("validateWeightGrams rejects zero and negatives", () => {
  assert.ok(validateWeightGrams(0));
  assert.ok(validateWeightGrams(-500));
});

test("a fractional weight is allowed — couriers bill fractional kg", () => {
  assert.equal(validateWeightGrams(1500.5), null);
});
