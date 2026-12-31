import { beforeEach, describe, expect, it, vi } from "vitest";

const getWorkers = vi.fn();
vi.mock("@/lib/queue", () => ({ getSyncJobsQueue: () => ({ getWorkers }) }));

import { checkCourierWorker } from "./worker-health";

describe("checkCourierWorker", () => {
  beforeEach(() => getWorkers.mockReset());

  it("reports a connected queue worker", async () => {
    getWorkers.mockResolvedValue([{ name: "sync-jobs" }]);
    expect(await checkCourierWorker()).toBe("connected");
  });

  it("distinguishes no workers from an unavailable check", async () => {
    getWorkers.mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ name: "GCP does not support client list" }])
      .mockRejectedValueOnce(new Error("Redis unavailable"));
    expect(await checkCourierWorker()).toBe("not_detected");
    expect(await checkCourierWorker()).toBe("unknown");
    expect(await checkCourierWorker()).toBe("unknown");
  });
});
