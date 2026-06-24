import http from "k6/http";
import { check, sleep } from "k6";
import { hmac } from "k6/crypto";
import { Counter } from "k6/metrics";

/**
 * 10,000-VU omnichannel webhook burst — scales the existing 4k
 * (docs/OmnichannelLoadTest-4k.md) scenario up to 10k concurrent senders
 * hitting the two HMAC-signed public webhook receivers:
 *
 *   - POST /api/webhooks/shopify   (X-Shopify-Hmac-Sha256, SHOPIFY_API_SECRET)
 *   - POST /api/webhooks/whatsapp  (X-Hub-Signature-256,   META_APP_SECRET)
 *
 * Leopards and ManyChat inbound routes are NOT included: both verify a
 * per-integration secret stored in `integrations.webhook_secret` (looked up
 * by row, not a static env var), so a valid signature requires a real
 * connected integration's secret rather than something this script can
 * generate standalone. Pass LEOPARDS_SECRET / MANYCHAT_SECRET (pulled from
 * a real connected test integration) and uncomment those scenarios below
 * if you want to include them.
 *
 * Run locally (capped by your machine):
 *   BASE_URL=https://staging.example.com \
 *   SHOPIFY_API_SECRET=... META_APP_SECRET=... \
 *   k6 run load-tests/k6-10k-webhook-burst.js
 *
 * Run on k6 Cloud (true 10k distributed VUs):
 *   k6 cloud login                       # one-time, needs your Grafana Cloud API token
 *   BASE_URL=... SHOPIFY_API_SECRET=... META_APP_SECRET=... \
 *   k6 cloud load-tests/k6-10k-webhook-burst.js
 *
 * IMPORTANT: point BASE_URL at a staging/test deployment unless you've
 * confirmed production capacity (Supabase plan, Redis, Vercel function
 * concurrency) and accepted the cost of a real 10k-VU burst.
 */

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";
const SHOPIFY_API_SECRET = __ENV.SHOPIFY_API_SECRET || "";
const META_APP_SECRET = __ENV.META_APP_SECRET || "";

const rateLimited = new Counter("rate_limited_responses");

/**
 * Fails the run immediately (instead of burning the full VU-minute quota on
 * 100%-401 traffic) if either signing secret wasn't actually exported.
 */
export function setup() {
  const missing = [];
  if (!SHOPIFY_API_SECRET) missing.push("SHOPIFY_API_SECRET");
  if (!META_APP_SECRET) missing.push("META_APP_SECRET");
  if (missing.length > 0) {
    throw new Error(
      `Missing required env var(s): ${missing.join(", ")}. ` +
        "Every request would sign with an empty key and get rejected with 401 " +
        "for the entire run — set these before invoking k6.",
    );
  }
}

export const options = {
  scenarios: {
    shopify_orders_webhook: {
      executor: "ramping-vus",
      exec: "shopifyWebhook",
      startVUs: 0,
      stages: [
        { duration: "1m", target: 1500 },
        { duration: "1m", target: 3000 },
        { duration: "1m", target: 6000 },
        { duration: "3m", target: 6000 },
        { duration: "1m", target: 0 },
      ],
      gracefulRampDown: "30s",
    },
    whatsapp_inbound_webhook: {
      executor: "ramping-vus",
      exec: "whatsappWebhook",
      startVUs: 0,
      stages: [
        { duration: "1m", target: 1000 },
        { duration: "1m", target: 2500 },
        { duration: "1m", target: 4000 },
        { duration: "3m", target: 4000 },
        { duration: "1m", target: 0 },
      ],
      gracefulRampDown: "30s",
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.02"],
    http_req_duration: ["p(95)<1000"],
  },
};

function shopifyHmac(rawBody) {
  return hmac("sha256", SHOPIFY_API_SECRET, rawBody, "base64");
}

function metaSignature(rawBody) {
  return "sha256=" + hmac("sha256", META_APP_SECRET, rawBody, "hex");
}

function randomId() {
  return `${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
}

/** Zero-padded 5-digit numeric suffix — safe to embed in a synthetic phone number (unlike slicing randomId(), which can include its "-" separator). */
function randomDigits5() {
  return String(Math.floor(Math.random() * 100_000)).padStart(5, "0");
}

export function shopifyWebhook() {
  const id = randomId();
  const body = JSON.stringify({
    id: Number(Date.now() % 1_000_000_000),
    name: `#LT${id}`,
    email: `loadtest+${id}@example.com`,
    total_price: (Math.random() * 5000 + 500).toFixed(2),
    currency: "PKR",
    financial_status: "pending",
    line_items: [{ id: 1, title: "Load Test Item", quantity: 1, price: "1000.00" }],
    customer: { id: Number(id.replace("-", "")), phone: "+923001234567" },
  });

  const res = http.post(`${BASE_URL}/api/webhooks/shopify`, body, {
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Topic": "orders/create",
      "X-Shopify-Shop-Domain": "loadtest.myshopify.com",
      "X-Shopify-Webhook-Id": id,
      "X-Shopify-Hmac-Sha256": shopifyHmac(body),
    },
    tags: { name: "shopify_webhook" },
  });

  if (res.status === 429) rateLimited.add(1);
  check(res, { "shopify webhook accepted (200) or rate-limited (429)": (r) => r.status === 200 || r.status === 429 });

  sleep(Math.random() * 2 + 0.5);
}

export function whatsappWebhook() {
  const id = randomId();
  const waId = `9230099${randomDigits5()}`;
  const body = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "loadtest-waba",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "923001234567", phone_number_id: "loadtest-phone-id" },
              contacts: [{ profile: { name: "Load Test" }, wa_id: waId }],
              messages: [
                {
                  from: waId,
                  id: `wamid.${id}`,
                  timestamp: `${Math.floor(Date.now() / 1000)}`,
                  type: "text",
                  text: { body: "Load test message" },
                },
              ],
            },
          },
        ],
      },
    ],
  });

  const res = http.post(`${BASE_URL}/api/webhooks/whatsapp`, body, {
    headers: {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": metaSignature(body),
    },
    tags: { name: "whatsapp_webhook" },
  });

  if (res.status === 429) rateLimited.add(1);
  check(res, { "whatsapp webhook accepted (200) or rate-limited (429)": (r) => r.status === 200 || r.status === 429 });

  sleep(Math.random() * 2 + 0.5);
}
