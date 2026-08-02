import { describe, expect, it, vi } from "vitest";

const { runInboxSync, runStrandedWebhookSweep } = await import("./stranded-webhook-sweep");

/** A minimal thenable query-builder mock matching Supabase's fluent + awaitable shape. */
function builder(result: { data?: unknown; error?: unknown } = { data: null, error: null }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "eq", "lt", "in", "returns"]) b[method] = vi.fn(self);
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

function makeSupabase(result: { data?: unknown; error?: unknown }) {
  const select = builder(result);
  const from = vi.fn((table: string) => {
    if (table !== "webhook_events") throw new Error(`unexpected supabase.from("${table}")`);
    return select;
  });
  return { client: { from } as never, select };
}

function makeQueue() {
  const add = vi.fn().mockResolvedValue(undefined);
  return { add } as never;
}

describe("runStrandedWebhookSweep", () => {
  it("is a no-op when nothing is stranded", async () => {
    const { client } = makeSupabase({ data: [], error: null });
    const queue = makeQueue();

    await runStrandedWebhookSweep(client, queue);

    expect((queue as { add: ReturnType<typeof vi.fn> }).add).not.toHaveBeenCalled();
  });

  it("only queries rows older than the staleness window (via .lt on created_at)", async () => {
    const { client, select } = makeSupabase({ data: [], error: null });
    const queue = makeQueue();

    await runStrandedWebhookSweep(client, queue);

    expect((select as { eq: ReturnType<typeof vi.fn> }).eq).toHaveBeenCalledWith("status", "received");
    expect((select as { lt: ReturnType<typeof vi.fn> }).lt).toHaveBeenCalledWith("created_at", expect.any(String));
  });

  it("re-enqueues each stranded row with jobId = webhook_events.id, matching the receiver's own dedupe key", async () => {
    const { client } = makeSupabase({
      data: [
        { id: "event-1", provider: "leopards", topic: "status_push" },
        { id: "event-2", provider: "postex", topic: "status_push" },
      ],
      error: null,
    });
    const queue = makeQueue();

    await runStrandedWebhookSweep(client, queue);

    const add = (queue as { add: ReturnType<typeof vi.fn> }).add;
    expect(add).toHaveBeenCalledTimes(2);
    expect(add).toHaveBeenCalledWith(
      "leopards:status_push",
      { webhookEventId: "event-1", provider: "leopards", topic: "status_push" },
      expect.objectContaining({ jobId: "event-1" }),
    );
    expect(add).toHaveBeenCalledWith(
      "postex:status_push",
      { webhookEventId: "event-2", provider: "postex", topic: "status_push" },
      expect.objectContaining({ jobId: "event-2" }),
    );
  });

  it("falls back to an empty topic string rather than throwing when topic is null", async () => {
    const { client } = makeSupabase({ data: [{ id: "event-3", provider: "shopify", topic: null }], error: null });
    const queue = makeQueue();

    await runStrandedWebhookSweep(client, queue);

    expect((queue as { add: ReturnType<typeof vi.fn> }).add).toHaveBeenCalledWith(
      "shopify:",
      { webhookEventId: "event-3", provider: "shopify", topic: "" },
      expect.objectContaining({ jobId: "event-3" }),
    );
  });

  it("keeps sweeping the rest when one row's re-enqueue fails, instead of aborting the whole sweep", async () => {
    const { client } = makeSupabase({
      data: [
        { id: "event-1", provider: "leopards", topic: "status_push" },
        { id: "event-2", provider: "postex", topic: "status_push" },
      ],
      error: null,
    });
    const add = vi.fn().mockRejectedValueOnce(new Error("redis down")).mockResolvedValueOnce(undefined);
    const queue = { add } as never;

    await expect(runStrandedWebhookSweep(client, queue)).resolves.toBeUndefined();

    expect(add).toHaveBeenCalledTimes(2);
  });

  it("surfaces a load failure instead of silently sweeping nothing", async () => {
    const { client } = makeSupabase({ data: null, error: { message: "connection terminated" } });
    const queue = makeQueue();

    await expect(runStrandedWebhookSweep(client, queue)).rejects.toThrow("connection terminated");
    expect((queue as { add: ReturnType<typeof vi.fn> }).add).not.toHaveBeenCalled();
  });
});

describe("runInboxSync", () => {
  it("scopes the stranded sweep to whatsapp and manychat providers", async () => {
    const { client, select } = makeSupabase({ data: [], error: null });
    const queue = makeQueue();

    await runInboxSync(client, queue);

    expect((select as { in: ReturnType<typeof vi.fn> }).in).toHaveBeenCalledWith("provider", [
      "whatsapp",
      "manychat",
    ]);
  });
});
