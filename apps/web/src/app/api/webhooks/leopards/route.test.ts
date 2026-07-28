import { describe, expect, it, vi, beforeEach } from "vitest";

const checkRateLimit = vi.fn();
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: (...a: unknown[]) => checkRateLimit(...a),
  getClientIp: () => "127.0.0.1",
}));

const createAdminClientMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => createAdminClientMock() }));

const getConnectedLeopardsCredentials = vi.fn();
const verifyLeopardsPushSecret = vi.fn();
vi.mock("@fabble/couriers", () => ({
  getConnectedLeopardsCredentials: (...a: unknown[]) => getConnectedLeopardsCredentials(...a),
  verifyLeopardsPushSecret: (...a: unknown[]) => verifyLeopardsPushSecret(...a),
}));

const queueAdd = vi.fn();
vi.mock("@/lib/queue", () => ({
  enqueueWebhookIngestJob: (...a: unknown[]) => queueAdd(...a),
  getWebhookIngestQueue: () => ({ add: (...a: unknown[]) => queueAdd(...a) }),
}));
vi.mock("@/lib/worker-wake", () => ({ ensureWorkerAwake: vi.fn(async () => ({ woke: false, reason: "test" })) }));

const { POST } = await import("./route");

/** Thenable + fluent query-builder mock matching Supabase-js's shape. */
function builder(result: { data?: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  for (const method of ["select", "eq", "upsert"]) b[method] = vi.fn(self);
  b.maybeSingle = vi.fn(() => Promise.resolve(result));
  b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return b;
}

function req(body: unknown, headers: Record<string, string> = { "x-leopards-secret": "shh" }) {
  return new Request("http://x/api/webhooks/leopards", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const validItem = { cn_number: "CN123", status: "dp" };

beforeEach(() => {
  checkRateLimit.mockReset().mockResolvedValue({ allowed: true });
  createAdminClientMock.mockReset();
  getConnectedLeopardsCredentials.mockReset().mockResolvedValue({ api_key: "k", api_password: "p", webhook_secret: "shh" });
  verifyLeopardsPushSecret.mockReset().mockImplementation((provided: string | null, expected: string | undefined) => provided === expected);
  queueAdd.mockReset().mockResolvedValue(undefined);
});

describe("POST /api/webhooks/leopards", () => {
  it("returns Leopards' documented [{status, errors}] shape on rate limit, not the generic error envelope", async () => {
    checkRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 5 });
    const res = await POST(req({ data: [validItem] }));
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual([{ status: 0, errors: ["Too many requests."] }]);
  });

  it("rejects a missing/invalid secret header with 401 and records it for forensics", async () => {
    verifyLeopardsPushSecret.mockReturnValue(false);
    const upsertBuilder = builder({ data: null, error: null });
    const admin = { from: vi.fn((_table: string) => upsertBuilder) };
    createAdminClientMock.mockReturnValue(admin);

    const res = await POST(req({ data: [validItem] }, { "x-leopards-secret": "wrong" }));

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual([{ status: 0, errors: ["Missing or invalid X-Leopards-Secret header."] }]);
    expect(upsertBuilder.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ signature_valid: false, status: "skipped" }),
      expect.anything(),
    );
    expect(admin.from).toHaveBeenCalledWith("webhook_events");
  });

  it("401s when Leopards isn't connected at all (no credentials to check the header against)", async () => {
    getConnectedLeopardsCredentials.mockResolvedValue(null);
    const upsertBuilder = builder({ data: null, error: null });
    const admin = { from: vi.fn(() => upsertBuilder) };
    createAdminClientMock.mockReturnValue(admin);

    const res = await POST(req({ data: [validItem] }));
    expect(res.status).toBe(401);
  });

  it("400s a payload that fails schema validation, without storing anything", async () => {
    const admin = { from: vi.fn() };
    createAdminClientMock.mockReturnValue(admin);

    const res = await POST(req({ data: [] }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body[0].status).toBe(0);
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("400s an unparseable body the same way, without throwing", async () => {
    const admin = { from: vi.fn() };
    createAdminClientMock.mockReturnValue(admin);

    const res = await POST(req("not json at all"));
    expect(res.status).toBe(400);
    expect(admin.from).not.toHaveBeenCalled();
  });

  it("stores the event, enqueues a webhook-ingest job, and acks 202", async () => {
    const upsertBuilder = builder({ data: { id: "event-1" }, error: null });
    const admin = { from: vi.fn(() => upsertBuilder) };
    createAdminClientMock.mockReturnValue(admin);

    const res = await POST(req({ data: [validItem] }));

    expect(res.status).toBe(202);
    expect(await res.json()).toEqual([{ status: 1, errors: [] }]);
    expect(queueAdd).toHaveBeenCalledTimes(1);
    const [, job] = queueAdd.mock.calls[0]!;
    expect(job).toEqual({ webhookEventId: "event-1", provider: "leopards", topic: "status_push" });
  });

  it("re-enqueues on a duplicate delivery instead of double-processing", async () => {
    const upsertBuilder = builder({ data: null, error: null }); // conflict -> ignored, no row returned
    const lookupBuilder = builder({ data: { id: "event-1", status: "received" }, error: null });
    const admin = { from: vi.fn().mockReturnValueOnce(upsertBuilder).mockReturnValueOnce(lookupBuilder) };
    createAdminClientMock.mockReturnValue(admin);

    const res = await POST(req({ data: [validItem] }));

    expect(res.status).toBe(202);
    expect(queueAdd).toHaveBeenCalledTimes(1);
    const [, job] = queueAdd.mock.calls[0]!;
    expect(job).toEqual({ webhookEventId: "event-1", provider: "leopards", topic: "status_push" });
  });

  it("500s so Leopards retries when storing the event fails outright", async () => {
    const admin = { from: vi.fn(() => ({ upsert: () => ({ select: () => ({ maybeSingle: () => Promise.reject(new Error("db down")) }) }) })) };
    createAdminClientMock.mockReturnValue(admin);

    const res = await POST(req({ data: [validItem] }));
    expect(res.status).toBe(500);
    expect((await res.json())[0].status).toBe(0);
  });

  it("500s but has already stored the event when enqueueing fails, so a retry self-heals", async () => {
    const upsertBuilder = builder({ data: { id: "event-1" }, error: null });
    const admin = { from: vi.fn(() => upsertBuilder) };
    createAdminClientMock.mockReturnValue(admin);
    queueAdd.mockRejectedValue(new Error("redis down"));

    const res = await POST(req({ data: [validItem] }));
    expect(res.status).toBe(500);
    expect((await res.json())[0].status).toBe(0);
  });
});
