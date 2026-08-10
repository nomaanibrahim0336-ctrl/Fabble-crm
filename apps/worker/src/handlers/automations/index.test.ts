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

/**
 * The scanners select their own candidates rather than being handed an
 * entity, so an unbounded select here does not fail loudly -- PostgREST
 * truncates at `max-rows` and returns 200. These assert the cap and the sort
 * are actually on the query, because losing either is invisible at runtime.
 */
const SCAN_BATCH_LIMIT = 500;

/** Records every builder call so a test can assert on `.limit()`/`.order()`. */
function scanBuilder(result: { data?: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  const methods = ["select", "eq", "in", "is", "or", "lt", "lte", "gte", "update", "insert", "order", "limit", "returns"];
  for (const method of methods) b[method] = vi.fn(self);
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

describe("scanner batch bounds", () => {
  it("caps and sorts the no-confirmation order scan, newest-eligible first", async () => {
    const rules = scanBuilder({ data: [{ id: "rule-1" }], error: null });
    const orders = scanBuilder({ data: [{ id: "order-1" }, { id: "order-2" }], error: null });
    const runs = scanBuilder({ data: [{ entity_id: "order-1" }], error: null });

    const from = vi.fn((table: string) => {
      if (table === "automation_rules") return rules;
      if (table === "orders") return orders;
      if (table === "automation_runs") return runs;
      throw new Error(`unexpected supabase.from("${table}")`);
    });
    serviceClient = { from } as never;

    const q = { add: vi.fn() };
    await createProcessAutomationJob(q as never, q as never)({
      data: { kind: "automation-no-confirmation-scan" },
    } as never);

    expect(orders.limit).toHaveBeenCalledWith(SCAN_BATCH_LIMIT);
    // DESC matters: firing does not change the order's status, so with ASC
    // the same already-fired rows would refill the batch forever.
    expect(orders.order).toHaveBeenCalledWith("created_at", { ascending: false });

    // Dedupe is scoped to this batch's ids, not to every run ever logged --
    // that read was itself unbounded and silently truncatable.
    expect(runs.in).toHaveBeenCalledWith("entity_id", ["order-1", "order-2"]);

    // order-1 already ran; only order-2 is enqueued.
    expect(q.add).toHaveBeenCalledTimes(1);
    expect(q.add).toHaveBeenCalledWith(
      "order.no_confirmation_24h",
      expect.objectContaining({ entityId: "order-2" }),
      expect.objectContaining({ jobId: "order.no_confirmation_24h|order-2" }),
    );
  });

  it("skips the dedupe read entirely when no orders are due", async () => {
    const rules = scanBuilder({ data: [{ id: "rule-1" }], error: null });
    const orders = scanBuilder({ data: [], error: null });
    const runs = scanBuilder({ data: [], error: null });

    const from = vi.fn((table: string) => {
      if (table === "automation_rules") return rules;
      if (table === "orders") return orders;
      if (table === "automation_runs") return runs;
      throw new Error(`unexpected supabase.from("${table}")`);
    });
    serviceClient = { from } as never;

    const q = { add: vi.fn() };
    await createProcessAutomationJob(q as never, q as never)({
      data: { kind: "automation-no-confirmation-scan" },
    } as never);

    expect(runs.select).not.toHaveBeenCalled();
    expect(q.add).not.toHaveBeenCalled();
  });

  it("caps and sorts the cart-abandoned scan, oldest first", async () => {
    const checkouts = scanBuilder({ data: [{ id: "co-1" }], error: null });
    const update = scanBuilder({ data: null, error: null });

    let call = 0;
    const from = vi.fn((table: string) => {
      if (table !== "checkouts") throw new Error(`unexpected supabase.from("${table}")`);
      // First touch is the candidate read; the next is the recovery stamp.
      return ++call === 1 ? checkouts : update;
    });
    serviceClient = { from } as never;

    const q = { add: vi.fn() };
    await createProcessAutomationJob(q as never, q as never)({
      data: { kind: "cart-abandoned-scan" },
    } as never);

    expect(checkouts.limit).toHaveBeenCalledWith(SCAN_BATCH_LIMIT);
    // ASC is safe here precisely because the stamp below removes the row from
    // the filter, so consecutive passes drain a backlog instead of resweeping.
    expect(checkouts.order).toHaveBeenCalledWith("shopify_updated_at", { ascending: true });
    expect(update.update).toHaveBeenCalledWith(
      expect.objectContaining({ recovery_sent_at: expect.any(String) }),
    );
    expect(q.add).toHaveBeenCalledTimes(1);
  });
});
