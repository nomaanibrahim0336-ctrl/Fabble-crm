import { describe, expect, it, vi, beforeEach } from "vitest";

const loadAutomationContext = vi.fn();
vi.mock("./context", () => ({ loadAutomationContext: (...a: unknown[]) => loadAutomationContext(...a) }));

const runAutomationAction = vi.fn();
vi.mock("./actions", () => ({ runAutomationAction: (...a: unknown[]) => runAutomationAction(...a) }));

vi.mock("../../supabase", () => ({ getServiceClient: () => serviceClient }));
vi.mock("../whatsapp/util", () => ({
  errMsg: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  getConnectedWhatsAppClient: vi.fn(),
  getWhatsAppSummaryRecipient: vi.fn(),
}));

let serviceClient: unknown;

const { createProcessAutomationJob } = await import("./index");

const UNIQUE_VIOLATION = "23505";

/** Thenable + fluent query-builder mock matching Supabase-js's shape. */
function builder(result: { data?: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "eq", "in", "insert", "update", "delete", "returns"]) b[method] = vi.fn(self);
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

const activeRule = {
  id: "rule-1",
  trigger: "order.confirmed",
  conditions: null,
  actions: [{ type: "send_wa_template", template: "order_confirmed" }],
  is_active: true,
  run_count: 0,
  schedule_mode: "event",
  timezone: "Asia/Karachi",
  quiet_hours_start: null,
  quiet_hours_end: null,
};

/**
 * Builds a supabase double whose `automation_runs` INSERT can be made to
 * fail with a unique violation — the database-level signal that another
 * concurrent delivery already claimed this (rule, entity) pair.
 */
function makeClient(opts: { claimConflicts?: boolean; rules?: unknown[] } = {}) {
  const runsInsert = builder(
    opts.claimConflicts ? { data: null, error: { code: UNIQUE_VIOLATION, message: "duplicate key" } } : { data: null, error: null },
  );
  const runsUpdate = builder({ data: null, error: null });
  const rulesSelect = builder({ data: opts.rules ?? [activeRule], error: null });
  const ruleCountUpdate = builder({ data: null, error: null });

  let rulesCalls = 0;
  let runsCalls = 0;
  const from = vi.fn((table: string) => {
    if (table === "automation_rules") {
      // First touch is the active-rules read; any later one is the
      // run_count bump after a successful run.
      return ++rulesCalls === 1 ? rulesSelect : ruleCountUpdate;
    }
    if (table === "automation_runs") {
      // Per rule: the claim INSERT first, then the terminal-status UPDATE.
      return ++runsCalls === 1 ? runsInsert : runsUpdate;
    }
    throw new Error(`unexpected supabase.from("${table}")`);
  });

  return { client: { from } as never, runsInsert, runsUpdate };
}

const queue = { add: vi.fn() } as never;

beforeEach(() => {
  loadAutomationContext.mockReset().mockResolvedValue({ order_id: "order-1" });
  runAutomationAction.mockReset().mockResolvedValue(undefined);
  (queue as { add: ReturnType<typeof vi.fn> }).add.mockReset?.();
});

describe("automation trigger idempotency", () => {
  it("claims the run BEFORE executing any action", async () => {
    const h = makeClient();
    serviceClient = h.client;
    const process = createProcessAutomationJob(queue, queue);

    await process({ data: { trigger: "order.confirmed", entityId: "order-1" } } as never);

    expect(h.runsInsert.insert).toHaveBeenCalledWith(
      expect.objectContaining({ rule_id: "rule-1", entity_id: "order-1", status: "running" }),
    );
    // The claim must be recorded before the side effect, not after — that
    // ordering is the entire fix.
    const claimOrder = h.runsInsert.insert.mock.invocationCallOrder[0]!;
    const actionOrder = runAutomationAction.mock.invocationCallOrder[0]!;
    expect(claimOrder).toBeLessThan(actionOrder);
  });

  it("does NOT send when another delivery already holds the claim (23505)", async () => {
    const h = makeClient({ claimConflicts: true });
    serviceClient = h.client;
    const process = createProcessAutomationJob(queue, queue);

    await process({ data: { trigger: "order.confirmed", entityId: "order-1" } } as never);

    // This is the duplicate-WhatsApp-message bug: the loser of the race must
    // stop having sent nothing.
    expect(runAutomationAction).not.toHaveBeenCalled();
  });

  it("marks the claim row success after the actions complete", async () => {
    const h = makeClient();
    serviceClient = h.client;
    const process = createProcessAutomationJob(queue, queue);

    await process({ data: { trigger: "order.confirmed", entityId: "order-1" } } as never);

    expect(h.runsUpdate.update).toHaveBeenCalledWith(expect.objectContaining({ status: "success" }));
  });

  it("marks the claim row failed when an action throws, without rethrowing", async () => {
    runAutomationAction.mockRejectedValue(new Error("WhatsApp 500"));
    const h = makeClient();
    serviceClient = h.client;
    const process = createProcessAutomationJob(queue, queue);

    await expect(process({ data: { trigger: "order.confirmed", entityId: "order-1" } } as never)).resolves.toBeUndefined();
    expect(h.runsUpdate.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "failed", detail: expect.objectContaining({ error: "WhatsApp 500" }) }),
    );
  });

  it("skips a rule whose conditions don't match, and records that as skipped", async () => {
    const h = makeClient({ rules: [{ ...activeRule, conditions: { payment_method: "cod" } }] });
    serviceClient = h.client;
    loadAutomationContext.mockResolvedValue({ order_id: "order-1", payment_method: "card" });
    const process = createProcessAutomationJob(queue, queue);

    await process({ data: { trigger: "order.confirmed", entityId: "order-1" } } as never);

    expect(runAutomationAction).not.toHaveBeenCalled();
    expect(h.runsUpdate.update).toHaveBeenCalledWith(
      expect.objectContaining({ status: "skipped", detail: { reason: "conditions_not_met" } }),
    );
  });
});
