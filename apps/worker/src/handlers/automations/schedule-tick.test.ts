import { describe, expect, it, vi } from "vitest";

const { runAutomationScheduleTick } = await import("./schedule-tick");

/** Thenable fluent mock. */
function builder(result: { data?: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "eq", "in", "lt", "limit", "order", "insert", "returns"]) {
    b[method] = vi.fn(self);
  }
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  // limit/insert resolve when awaited directly in some paths
  (b.limit as ReturnType<typeof vi.fn>).mockImplementation(() => {
    const lim = Object.assign(Promise.resolve(result), b);
    return lim;
  });
  (b.insert as ReturnType<typeof vi.fn>).mockImplementation(() => Promise.resolve(result));
  return b;
}

describe("runAutomationScheduleTick", () => {
  it("claims due daily slot once and enqueues onlyRuleId jobs", async () => {
    const now = new Date("2026-08-02T04:00:00.000Z"); // 09:00 PKT
    const clock = builder({
      data: {
        id: true,
        schedule_tick_enabled: true,
        no_confirmation_scan_minutes: 60,
        abandoned_cart_scan_minutes: 30,
        fulfillment_sweep_minutes: 15,
        stranded_webhook_sweep_minutes: 10,
        daily_summary_time: "17:00",
        daily_summary_timezone: "UTC",
      },
      error: null,
    });
    const rules = builder({
      data: [
        {
          id: "rule-1",
          trigger: "order.no_confirmation_24h",
          actions: [{ type: "notify_team", message: "ping" }],
          schedule_mode: "daily",
          schedule_time: "09:00",
          timezone: "Asia/Karachi",
        },
      ],
      error: null,
    });
    const firings = builder({ data: null, error: null });
    const orders = builder({
      data: [{ id: "order-1" }, { id: "order-2" }],
      error: null,
    });

    const supabase = {
      from: (table: string) => {
        if (table === "automation_clock_settings") return clock;
        if (table === "automation_rules") return rules;
        if (table === "automation_schedule_firings") return firings;
        if (table === "orders") return orders;
        throw new Error(`unexpected table ${table}`);
      },
    };

    const queue = { add: vi.fn().mockResolvedValue({ id: "job" }) };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await runAutomationScheduleTick(supabase as any, queue as any, now);
    expect(result.fired).toBe(1);
    expect(firings.insert).toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(queue.add.mock.calls[0]![1]).toMatchObject({
      trigger: "order.no_confirmation_24h",
      entityId: "order-1",
      onlyRuleId: "rule-1",
    });
  });

  it("skips when schedule tick disabled", async () => {
    const clock = builder({
      data: { id: true, schedule_tick_enabled: false },
      error: null,
    });
    const supabase = {
      from: (table: string) => {
        if (table === "automation_clock_settings") return clock;
        throw new Error(`unexpected table ${table}`);
      },
    };
    const queue = { add: vi.fn() };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await runAutomationScheduleTick(supabase as any, queue as any);
    expect(result).toEqual({ fired: 0, skipped: 0 });
    expect(queue.add).not.toHaveBeenCalled();
  });
});
