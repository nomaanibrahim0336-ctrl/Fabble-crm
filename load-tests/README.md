# Load tests

## `k6-10k-webhook-burst.js`

10,000-VU combined burst (6,000 Shopify + 4,000 WhatsApp) against the two
HMAC-signed public webhook receivers. Scales up the prior pgbench-based
`docs/OmnichannelLoadTest-4k.md` scenario from the DB layer to the real HTTP
layer, including the Redis rate limiter added since then.

### Prerequisites

- [k6](https://k6.io/docs/get-started/installation/) installed locally, or a
  [Grafana Cloud](https://grafana.com/products/cloud/) account with a k6 Cloud
  API token for true distributed 10k-VU execution (a single local machine
  will usually bottleneck well before the app does).
- A target deployment to point at — **use staging, not production**, unless
  you've confirmed Supabase/Redis/Vercel capacity and accept the cost of a
  real 10k-VU burst.
- That deployment's `SHOPIFY_API_SECRET` and `META_APP_SECRET` values (same
  secrets the app verifies webhook signatures against).

### Run locally

```bash
BASE_URL=https://staging.example.com \
SHOPIFY_API_SECRET=... \
META_APP_SECRET=... \
k6 run load-tests/k6-10k-webhook-burst.js
```

### Run on k6 Cloud (real distributed 10k VUs)

```bash
k6 login cloud   # one-time; prompts for your Grafana Cloud API token

BASE_URL=https://staging.example.com \
SHOPIFY_API_SECRET=... \
META_APP_SECRET=... \
k6 cloud load-tests/k6-10k-webhook-burst.js
```

### What it checks

- `http_req_failed` rate stays under 2%
- `http_req_duration` p95 stays under 1s
- 429 responses (rate-limited) are tracked separately and still counted as a
  "pass" check — the rate limiter is keyed per **source IP**
  (`ratelimit:<scope>:<ip>` in `apps/web/src/lib/rate-limit.ts`), at
  `limit: 120 / 10s`, not per total VU count. How early/often 429s show up
  therefore depends entirely on how many distinct egress IPs your k6 Cloud
  load zone actually uses — VUs sharing an IP exhaust that IP's 120/10s
  budget regardless of how many total VUs are running, so don't expect a
  clean "429s start once total VUs cross some threshold" curve. The point of
  this check is that the app degrades gracefully under throttling (429s, not
  500s/crashes) — not to validate a specific VU count at which limiting
  kicks in.

### Not included

Leopards (`/api/webhooks/leopards`) and ManyChat (`/api/inbound/manychat/*`)
both verify a **per-integration** secret read from the `integrations` table,
not a static env var — there's no way to forge a valid signature without a
real connected test integration's `webhook_secret`. To include them, pull
that value from a real (non-production) connected integration and extend the
script with the same `hmac`-signing pattern used for Shopify/WhatsApp above.
