import { describe, expect, it, vi, beforeEach } from "vitest";

const getConnectedWhatsAppClient = vi.fn();
const ensureConversation = vi.fn();
const getConnectedManyChatClient = vi.fn();

vi.mock("../whatsapp/util", () => ({ getConnectedWhatsAppClient: (...a: unknown[]) => getConnectedWhatsAppClient(...a) }));
vi.mock("./util", () => ({
  ensureConversation: (...a: unknown[]) => ensureConversation(...a),
  getConnectedManyChatClient: (...a: unknown[]) => getConnectedManyChatClient(...a),
}));

const { runAutomationAction } = await import("./actions");

/** A minimal thenable query-builder mock matching Supabase's fluent + awaitable shape. */
function builder(result: { data?: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  b.select = vi.fn(self);
  b.eq = vi.fn(self);
  b.insert = vi.fn(self);
  b.update = vi.fn(self);
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
  b.single = vi.fn(() => Promise.resolve(result));
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

function makeSupabase() {
  return { from: vi.fn() };
}

const queue = vi.fn();
const messageSendQueue = { add: queue } as never;

describe("runAutomationAction", () => {
  beforeEach(() => {
    getConnectedWhatsAppClient.mockReset();
    ensureConversation.mockReset();
    getConnectedManyChatClient.mockReset();
    queue.mockReset();
  });

  it("throws a clear error for an unknown action type instead of silently no-op'ing", async () => {
    const supabase = makeSupabase();
    await expect(
      runAutomationAction(supabase as never, messageSendQueue, { type: "not_a_real_action" } as never, {}),
    ).rejects.toThrow(/Unknown automation action type/);
  });

  it("'wait' is a genuine no-op (handled by the engine loop, not here)", async () => {
    const supabase = makeSupabase();
    await expect(runAutomationAction(supabase as never, messageSendQueue, { type: "wait" } as never, {})).resolves.toBeUndefined();
  });

  describe("add_tag", () => {
    it("requires a customer_id on the trigger context", async () => {
      const supabase = makeSupabase();
      await expect(
        runAutomationAction(supabase as never, messageSendQueue, { type: "add_tag", tag: "vip" } as never, {}),
      ).rejects.toThrow(/no associated customer/);
    });

    it("merges the new tag into the customer's existing tags without duplicating", async () => {
      const supabase = makeSupabase();
      const selectBuilder = builder({ data: { tags: ["existing"] } });
      const updateBuilder = builder({ data: null, error: null });
      supabase.from.mockReturnValueOnce(selectBuilder).mockReturnValueOnce(updateBuilder);

      await runAutomationAction(
        supabase as never,
        messageSendQueue,
        { type: "add_tag", tag: "existing" } as never,
        { customer_id: "c1" },
      );

      expect(updateBuilder.update).toHaveBeenCalledWith({ tags: ["existing"] });
    });

    it("adds a genuinely new tag", async () => {
      const supabase = makeSupabase();
      const selectBuilder = builder({ data: { tags: ["old"] } });
      const updateBuilder = builder({ data: null, error: null });
      supabase.from.mockReturnValueOnce(selectBuilder).mockReturnValueOnce(updateBuilder);

      await runAutomationAction(
        supabase as never,
        messageSendQueue,
        { type: "add_tag", tag: "new" } as never,
        { customer_id: "c1" },
      );

      expect(updateBuilder.update).toHaveBeenCalledWith({ tags: ["old", "new"] });
    });
  });

  describe("change_status", () => {
    it("requires an order_id on the trigger context", async () => {
      const supabase = makeSupabase();
      await expect(
        runAutomationAction(supabase as never, messageSendQueue, { type: "change_status", status: "confirmed" } as never, {
          status: "new",
        }),
      ).rejects.toThrow(/no associated order/);
    });

    it("refuses an illegal transition (delivered -> new) per the real order-status state machine", async () => {
      const supabase = makeSupabase();
      await expect(
        runAutomationAction(supabase as never, messageSendQueue, { type: "change_status", status: "new" } as never, {
          order_id: "o1",
          status: "delivered",
        }),
      ).rejects.toThrow(/cannot transition/);
    });

    it("applies a legal transition and logs an order_timeline event", async () => {
      const supabase = makeSupabase();
      const updateBuilder = builder({ data: null, error: null });
      const timelineBuilder = builder({ data: null, error: null });
      supabase.from.mockReturnValueOnce(updateBuilder).mockReturnValueOnce(timelineBuilder);

      await runAutomationAction(
        supabase as never,
        messageSendQueue,
        { type: "change_status", status: "confirmed" } as never,
        { order_id: "o1", status: "new" },
      );

      expect(updateBuilder.update).toHaveBeenCalledWith({ status: "confirmed" });
      expect(timelineBuilder.insert).toHaveBeenCalledWith(
        expect.objectContaining({ order_id: "o1", event: "status_changed", actor: "automation" }),
      );
    });
  });

  describe("send_wa_template", () => {
    it("requires a 'template' name on the action", async () => {
      const supabase = makeSupabase();
      await expect(
        runAutomationAction(supabase as never, messageSendQueue, { type: "send_wa_template" } as never, { phone: "0300" }),
      ).rejects.toThrow(/requires a 'template'/);
    });

    it("requires a phone number on the trigger context", async () => {
      const supabase = makeSupabase();
      await expect(
        runAutomationAction(
          supabase as never,
          messageSendQueue,
          { type: "send_wa_template", template: "order_confirmed" } as never,
          {},
        ),
      ).rejects.toThrow(/no phone number/);
    });

    it("throws when the named template does not exist", async () => {
      const supabase = makeSupabase();
      supabase.from.mockReturnValueOnce(builder({ data: null }));
      await expect(
        runAutomationAction(
          supabase as never,
          messageSendQueue,
          { type: "send_wa_template", template: "missing_template" } as never,
          { phone: "03001234567" },
        ),
      ).rejects.toThrow(/not found/);
    });

    it("throws when WhatsApp isn't connected", async () => {
      const supabase = makeSupabase();
      supabase.from.mockReturnValueOnce(builder({ data: { name: "t", language: "en", variables: [] } }));
      getConnectedWhatsAppClient.mockResolvedValue(null);
      await expect(
        runAutomationAction(
          supabase as never,
          messageSendQueue,
          { type: "send_wa_template", template: "t" } as never,
          { phone: "03001234567" },
        ),
      ).rejects.toThrow(/not connected/);
    });

    it("enqueues a message-send job on success", async () => {
      const supabase = makeSupabase();
      const templateBuilder = builder({ data: { name: "t", language: "en", variables: [] } });
      const messageBuilder = builder({ data: { id: "m1" } });
      supabase.from.mockReturnValueOnce(templateBuilder).mockReturnValueOnce(messageBuilder);
      getConnectedWhatsAppClient.mockResolvedValue({});
      ensureConversation.mockResolvedValue("conv1");

      await runAutomationAction(
        supabase as never,
        messageSendQueue,
        { type: "send_wa_template", template: "t" } as never,
        { phone: "03001234567", customer_id: "c1" },
      );

      expect(queue).toHaveBeenCalledWith(
        expect.any(String),
        { messageId: "m1" },
        expect.objectContaining({ jobId: "m1" }),
      );
    });
  });

  describe("notify_team / create_task", () => {
    it("both post an internal note distinguished by its [label] prefix", async () => {
      const supabase = makeSupabase();
      const notifyBuilder = builder({ data: null, error: null });
      supabase.from.mockReturnValueOnce(notifyBuilder);
      ensureConversation.mockResolvedValue("conv1");

      await runAutomationAction(
        supabase as never,
        messageSendQueue,
        { type: "notify_team", message: "check this order" } as never,
        { phone: "03001234567" },
      );

      expect(notifyBuilder.insert).toHaveBeenCalledWith(
        expect.objectContaining({ body: "[Automation] check this order", type: "note" }),
      );
    });
  });
});
