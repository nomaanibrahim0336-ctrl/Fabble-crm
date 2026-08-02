import { test, expect } from "@playwright/test";

/**
 * Contract tests for the external-facing webhook/inbound receivers. These
 * routes are listed in PUBLIC_API_PREFIXES (apps/web/src/middleware.ts) and
 * bypass session auth entirely -- each implements its own provider-specific
 * shared-secret/HMAC check instead. Real behavior read from source (never
 * modified):
 *   apps/web/src/app/api/webhooks/leopards/route.ts   (x-leopards-secret)
 *   apps/web/src/app/api/webhooks/shopify/route.ts    (x-shopify-hmac-sha256, HMAC over raw body)
 *   apps/web/src/app/api/webhooks/whatsapp/route.ts   (GET hub.challenge handshake; POST x-hub-signature-256)
 *   apps/web/src/app/api/inbound/manychat/lead/route.ts   (x-hub-secret)
 *   apps/web/src/app/api/inbound/manychat/order/route.ts  (x-hub-secret)
 *
 * These specs only exercise the auth-rejection and malformed-body paths,
 * which are deterministic regardless of this environment's real webhook
 * secrets. Exercising the success path would require knowing this
 * deployment's actual provider secrets, which a QA suite must not assume
 * or fabricate.
 */

test.describe("Leopards push webhook", () => {
  test("rejects a missing X-Leopards-Secret header with 401", async ({ request }) => {
    const res = await request.post("/api/webhooks/leopards", { data: { data: [{ cn_number: "1", status: "delivered" }] } });
    expect(res.status()).toBe(401);
    const body = await res.json();
    expect(body[0]?.status).toBe(0);
  });

  test("rejects an obviously wrong secret with 401, not a 500", async ({ request }) => {
    const res = await request.post("/api/webhooks/leopards", {
      headers: { "x-leopards-secret": "definitely-not-the-real-secret" },
      data: { data: [{ cn_number: "1", status: "delivered" }] },
    });
    expect(res.status()).toBe(401);
  });

  test("GET is not implemented (auto 405)", async ({ request }) => {
    const res = await request.get("/api/webhooks/leopards");
    expect(res.status()).toBe(405);
  });
});

test.describe("Shopify webhook", () => {
  test("rejects a missing/invalid X-Shopify-Hmac-Sha256 header with 401", async ({ request }) => {
    const res = await request.post("/api/webhooks/shopify", { data: { id: 1 } });
    expect(res.status()).toBe(401);
    const body = await res.json();
    expect(body.error?.code).toBe("unauthorized");
  });

  test("GET is not implemented (auto 405)", async ({ request }) => {
    const res = await request.get("/api/webhooks/shopify");
    expect(res.status()).toBe(405);
  });
});

test.describe("WhatsApp webhook -- GET verification handshake", () => {
  test("rejects a wrong hub.verify_token with 403 Forbidden (plain text)", async ({ request }) => {
    const res = await request.get(
      "/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=12345",
    );
    expect(res.status()).toBe(403);
    const text = await res.text();
    expect(text).toBe("Forbidden");
  });

  // These two assert the response BODY as well as the status. A bare
  // `toBe(403)` is not sufficient: any proxy, WAF or network-egress policy in
  // front of the app can also answer 403, satisfying a status-only assertion
  // and reporting a false PASS while the request never reached the app.
  // Observed in practice -- a sandboxed runner answered `403 host_not_allowed`
  // to every request, and these were the only two specs in the entire suite
  // that "passed". `route.ts` answers exactly "Forbidden" here, so checking
  // the body proves the response genuinely came from the app.
  test("rejects a missing hub.challenge even with mode=subscribe", async ({ request }) => {
    const res = await request.get("/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong-token");
    expect(res.status()).toBe(403);
    expect(await res.text()).toBe("Forbidden");
  });

  test("rejects hub.mode values other than 'subscribe'", async ({ request }) => {
    const res = await request.get(
      "/api/webhooks/whatsapp?hub.mode=unsubscribe&hub.verify_token=wrong-token&hub.challenge=12345",
    );
    expect(res.status()).toBe(403);
    expect(await res.text()).toBe("Forbidden");
  });
});

test.describe("WhatsApp webhook -- POST message receiver", () => {
  test("rejects a missing/invalid X-Hub-Signature-256 header with 401", async ({ request }) => {
    const res = await request.post("/api/webhooks/whatsapp", { data: { object: "whatsapp_business_account" } });
    expect(res.status()).toBe(401);
    const body = await res.json();
    expect(body.error?.code).toBe("unauthorized");
  });
});

test.describe("ManyChat inbound -- lead", () => {
  test("rejects a missing X-Hub-Secret header with 401", async ({ request }) => {
    const res = await request.post("/api/inbound/manychat/lead", { data: { phone: "03001234567" } });
    expect(res.status()).toBe(401);
    const body = await res.json();
    expect(body.error?.code).toBe("UNAUTHORIZED");
  });

  test("GET is not implemented (auto 405)", async ({ request }) => {
    const res = await request.get("/api/inbound/manychat/lead");
    expect(res.status()).toBe(405);
  });
});

test.describe("ManyChat inbound -- order", () => {
  test("rejects a missing X-Hub-Secret header with 401", async ({ request }) => {
    const res = await request.post("/api/inbound/manychat/order", {
      data: { phone: "03001234567", items: [{ title: "x", quantity: 1, unit_price: 100 }] },
    });
    expect(res.status()).toBe(401);
    const body = await res.json();
    expect(body.error?.code).toBe("UNAUTHORIZED");
  });

  test("GET is not implemented (auto 405)", async ({ request }) => {
    const res = await request.get("/api/inbound/manychat/order");
    expect(res.status()).toBe(405);
  });
});
