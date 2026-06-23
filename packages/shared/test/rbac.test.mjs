// Unit tests for the RBAC capability matrix (spec section 7).
// Runs against the compiled output: `npm run build && npm test` in
// packages/shared (or `npm test --workspace=@fabble/shared` from the root).
import assert from "node:assert/strict";
import test from "node:test";

import { can, CAPABILITIES, isRole, ROLES } from "../dist/rbac.js";

test("owner can do everything", () => {
  for (const capability of CAPABILITIES) {
    assert.equal(can("owner", capability), true, `owner should have '${capability}'`);
  }
});

test("viewer can only view", () => {
  assert.equal(can("viewer", "view"), true);
  for (const capability of CAPABILITIES) {
    if (capability === "view") continue;
    assert.equal(can("viewer", capability), false, `viewer should NOT have '${capability}'`);
  }
});

test("only owner can manage integrations, team, and delete orders/products", () => {
  for (const capability of ["integrations.manage", "team.manage", "orders.delete", "products.delete"]) {
    assert.equal(can("owner", capability), true);
    assert.equal(can("manager", capability), false, `manager should NOT have '${capability}'`);
    assert.equal(can("agent", capability), false, `agent should NOT have '${capability}'`);
  }
});

test("agent can write orders/customers and send from the inbox, but not adjust inventory", () => {
  assert.equal(can("agent", "orders.write"), true);
  assert.equal(can("agent", "customers.write"), true);
  assert.equal(can("agent", "inbox.send"), true);
  assert.equal(can("agent", "inventory.adjust"), false);
});

test("isRole accepts only the four known roles", () => {
  for (const role of ROLES) {
    assert.equal(isRole(role), true);
  }
  assert.equal(isRole("superadmin"), false);
  assert.equal(isRole(""), false);
  assert.equal(isRole(null), false);
  assert.equal(isRole(undefined), false);
  assert.equal(isRole(42), false);
});
