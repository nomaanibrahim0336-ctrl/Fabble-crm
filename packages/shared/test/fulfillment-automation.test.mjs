// Unit tests for the Order Fulfillment Automation's stage-gating and
// button-payload helpers.
// Runs against the compiled output: `npm run build && npm test` in
// packages/shared (or `npm test --workspace=@fabble/shared` from the root).
import assert from "node:assert/strict";
import test from "node:test";

import {
  FULFILLMENT_STAGES,
  isFulfillmentButtonPayload,
  isFulfillmentStageEnabled,
} from "../dist/fulfillment-automation.js";

function settings(overrides = {}) {
  return {
    id: true,
    enabled: true,
    stage_verification_enabled: true,
    stage_packing_enabled: true,
    stage_courier_booking_enabled: true,
    stage_dispatch_enabled: true,
    stage_delivery_tracking_enabled: true,
    stage_failed_delivery_enabled: true,
    reminders_enabled: true,
    default_courier: "leopards",
    default_weight_grams: 500,
    default_pieces: 1,
    template_verification: null,
    template_verification_reconsideration: null,
    template_packing_auth: null,
    template_packing_reconsideration: null,
    template_dispatch: null,
    template_out_for_delivery: null,
    template_delivered: null,
    template_failed_delivery: null,
    template_failed_delivery_reconsideration: null,
    template_not_interested: null,
    updated_at: new Date(0).toISOString(),
    updated_by: null,
    ...overrides,
  };
}

test("isFulfillmentStageEnabled is false for every stage when the master switch is off", () => {
  const off = settings({ enabled: false });
  for (const stage of FULFILLMENT_STAGES) {
    assert.equal(isFulfillmentStageEnabled(off, stage), false, `${stage} should be disabled when master is off`);
  }
});

test("isFulfillmentStageEnabled respects each stage's own toggle independently", () => {
  const s = settings({ stage_packing_enabled: false, stage_dispatch_enabled: false });
  assert.equal(isFulfillmentStageEnabled(s, "verification"), true);
  assert.equal(isFulfillmentStageEnabled(s, "packing_authorization"), false);
  assert.equal(isFulfillmentStageEnabled(s, "courier_booking"), true);
  assert.equal(isFulfillmentStageEnabled(s, "dispatch"), false);
  assert.equal(isFulfillmentStageEnabled(s, "delivery_tracking"), true);
  assert.equal(isFulfillmentStageEnabled(s, "failed_delivery_resolution"), true);
});

test("isFulfillmentStageEnabled treats 'completed' as always enabled once the master switch is on", () => {
  assert.equal(isFulfillmentStageEnabled(settings(), "completed"), true);
});

test("isFulfillmentButtonPayload accepts only the four known payloads", () => {
  assert.equal(isFulfillmentButtonPayload("FULFILLMENT_YES"), true);
  assert.equal(isFulfillmentButtonPayload("FULFILLMENT_NO"), true);
  assert.equal(isFulfillmentButtonPayload("FULFILLMENT_CONFIRM"), true);
  assert.equal(isFulfillmentButtonPayload("FULFILLMENT_REJECT"), true);
  assert.equal(isFulfillmentButtonPayload("Yes"), false);
  assert.equal(isFulfillmentButtonPayload(""), false);
  assert.equal(isFulfillmentButtonPayload(null), false);
  assert.equal(isFulfillmentButtonPayload(undefined), false);
});
