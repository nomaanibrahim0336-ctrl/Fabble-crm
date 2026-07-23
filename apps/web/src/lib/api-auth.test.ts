import { describe, expect, it, vi } from "vitest";
import type { Role, Capability } from "@fabble/shared";
import { ROLES, CAPABILITIES, can } from "@fabble/shared";

const getCurrentProfile = vi.fn();
vi.mock("@/lib/auth", () => ({
  getCurrentProfile: (...args: unknown[]) => getCurrentProfile(...args),
}));

// Imported AFTER the mock is registered so api-auth.ts picks up the mocked module.
const { requireRole, apiError } = await import("./api-auth");

function profileFor(role: Role) {
  return {
    user: { id: "u1" },
    profile: { id: "u1", full_name: "Test User", role, is_active: true },
  };
}

describe("apiError", () => {
  it("returns the spec's { error: { code, message } } envelope with the given status", async () => {
    const res = apiError(404, "NOT_FOUND", "Order not found.");
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body).toEqual({ error: { code: "NOT_FOUND", message: "Order not found." } });
  });
});

describe("requireRole", () => {
  it("returns 401 UNAUTHENTICATED when there is no session", async () => {
    getCurrentProfile.mockResolvedValueOnce(null);
    const result = await requireRole("view");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(401);
      const body = await result.response.json();
      expect(body.error.code).toBe("UNAUTHENTICATED");
    }
  });

  it("returns 403 FORBIDDEN with the role and capability named in the message when denied", async () => {
    getCurrentProfile.mockResolvedValueOnce(profileFor("viewer"));
    const result = await requireRole("orders.write");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.response.status).toBe(403);
      const body = await result.response.json();
      expect(body.error.code).toBe("FORBIDDEN");
      expect(body.error.message).toContain("viewer");
      expect(body.error.message).toContain("orders.write");
    }
  });

  it("returns ok:true with the auth payload when the role has the capability", async () => {
    const auth = profileFor("owner");
    getCurrentProfile.mockResolvedValueOnce(auth);
    const result = await requireRole("team.manage");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.auth).toBe(auth);
    }
  });

  // Exhaustive matrix check: every (role, capability) pair requireRole()
  // resolves must agree exactly with @fabble/shared's own can() -- this is
  // the single source of truth per the RBAC docs, so requireRole must never
  // diverge from it in either direction.
  for (const role of ROLES) {
    for (const capability of CAPABILITIES) {
      it(`role='${role}' capability='${capability}' matches can(role, capability) = ${can(role, capability)}`, async () => {
        getCurrentProfile.mockResolvedValueOnce(profileFor(role));
        const result = await requireRole(capability as Capability);
        expect(result.ok).toBe(can(role, capability));
      });
    }
  }
});
