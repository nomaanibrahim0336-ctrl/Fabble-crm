import { afterEach, describe, expect, it, vi } from "vitest";

describe("resolveWorkerWakeBackend", () => {
  const envKeys = ["AWS_REGION", "ECS_CLUSTER", "ECS_SERVICE", "WORKER_WAKE_URL"] as const;
  const snapshot: Record<string, string | undefined> = {};

  afterEach(() => {
    for (const key of envKeys) {
      if (snapshot[key] === undefined) delete process.env[key];
      else process.env[key] = snapshot[key];
    }
    vi.resetModules();
  });

  function stash() {
    for (const key of envKeys) snapshot[key] = process.env[key];
  }

  it("prefers ECS when cluster/service/region are set", async () => {
    stash();
    process.env.AWS_REGION = "ap-southeast-1";
    process.env.ECS_CLUSTER = "fabble";
    process.env.ECS_SERVICE = "worker";
    process.env.WORKER_WAKE_URL = "https://example.com/wake";
    const { resolveWorkerWakeBackend } = await import("./worker-wake");
    expect(resolveWorkerWakeBackend()).toBe("ecs");
  });

  it("falls back to HTTP wake URL", async () => {
    stash();
    delete process.env.AWS_REGION;
    delete process.env.ECS_CLUSTER;
    delete process.env.ECS_SERVICE;
    process.env.WORKER_WAKE_URL = "https://example.com/wake";
    const { resolveWorkerWakeBackend } = await import("./worker-wake");
    expect(resolveWorkerWakeBackend()).toBe("http");
  });

  it("returns none when no wake backend is configured", async () => {
    stash();
    delete process.env.AWS_REGION;
    delete process.env.ECS_CLUSTER;
    delete process.env.ECS_SERVICE;
    delete process.env.WORKER_WAKE_URL;
    const { resolveWorkerWakeBackend } = await import("./worker-wake");
    expect(resolveWorkerWakeBackend()).toBe("none");
  });
});
