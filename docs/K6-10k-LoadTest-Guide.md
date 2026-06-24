# 10,000-User k6 Load Test — Complete Execution Guide

This walks through running `load-tests/k6-10k-webhook-burst.js` end-to-end on
k6 Cloud (Grafana Cloud), step by step, from zero.

---

## 0. What this test actually does

It is **not** 10,000 people clicking around the dashboard. It simulates
10,000 concurrent *webhook senders* (Shopify + WhatsApp/Meta) hammering your
two public webhook receivers:

- `POST /api/webhooks/shopify`
- `POST /api/webhooks/whatsapp`

Each request carries a correctly computed HMAC signature, so it passes your
real signature verification instead of being rejected as forged. The goal is
to confirm the app survives a 10k-VU burst — accepting traffic until the
Redis rate limiter kicks in, then shedding load with clean `429`s instead of
crashing or timing out.

It does **not** touch Leopards or ManyChat (see `load-tests/README.md` for
why), and it does **not** log in or exercise the authenticated dashboard/UI.

---

## 1. Decide what you're testing against

**Use a staging deployment, not production**, unless you've explicitly
decided you're OK with:
- Real Supabase compute/API usage and cost for ~10 minutes of sustained load
- Real Redis ops (rate limiter checks)
- Vercel function invocation cost/concurrency limits being hit for real

If you don't have a staging deployment yet, the safest option is a second
Vercel project + Railway worker + Supabase project, all deployed from the
same branch, with test-only secrets. If you're confident in your production
capacity and cost tolerance, you can point this at production instead — just
do it deliberately, not by default.

---

## 2. Get a Grafana Cloud account + k6 Cloud API token

1. Go to https://grafana.com/auth/sign-up/create-user and sign up (or sign in
   if you already connected Grafana via GitHub, per your earlier message).
2. From the Grafana Cloud portal, open **k6** (left sidebar) → this provisions
   a k6 Cloud project for your account automatically on first visit.
3. Go to **Settings → API token** inside k6 Cloud (or directly:
   https://app.k6.io/account/api-token) and copy your **API token**.
4. Note your plan's VU limits — the free tier caps concurrent VUs well below
   10,000 (roughly 50). To actually run **10,000 concurrent VUs** you need a
   paid k6 Cloud plan with sufficient VU-hours/concurrency. If you're staying
   on the free tier, you'll need to scale the script's `target` values down
   to whatever your plan allows (see step 6).

---

## 3. Install k6 locally

You need the k6 CLI on your own machine (or a CI runner) to *submit* the test
to k6 Cloud — the actual load generation happens on Grafana's infrastructure,
not your laptop, once you use `k6 cloud` (as opposed to `k6 run`).

```bash
# macOS
brew install k6

# Windows (winget)
winget install k6

# Linux (Debian/Ubuntu)
sudo gpg -k
sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" | sudo tee /etc/apt/sources.list.d/k6.list
sudo apt-get update
sudo apt-get install k6
```

Verify: `k6 version`

---

## 4. Authenticate the CLI with your k6 Cloud token

```bash
k6 login cloud --token <YOUR_API_TOKEN_FROM_STEP_2>
```

This stores the token in `~/.config/loadimpact/k6/config.json` (Linux/Mac) so
you don't need to pass it on every run.

---

## 5. Get the secrets the script needs

The script signs every request the same way your app verifies it — it needs
your target deployment's actual secrets:

| Env var | Where to find it |
|---|---|
| `BASE_URL` | Your staging (or production) URL, e.g. `https://fabble-staging.vercel.app` |
| `SHOPIFY_API_SECRET` | Vercel project → Settings → Environment Variables (same value the app uses) |
| `META_APP_SECRET` | Vercel project → Settings → Environment Variables (same value the app uses) |

Pull these from your **own** Vercel dashboard (or wherever your staging env
vars live) — never hardcode them into the script file itself, since that
file is committed to the repo.

---

## 6. (If on a limited k6 Cloud plan) scale the VU targets down

Open `load-tests/k6-10k-webhook-burst.js` and look at the `stages` arrays in
`options.scenarios`. Each scenario ramps `target` up to 6,000 / 4,000 VUs. If
your k6 Cloud plan caps concurrent VUs lower (e.g. 50 on the free tier),
reduce every `target` value proportionally so the sum across both scenarios
stays under your plan's ceiling — e.g. for a 50-VU cap, something like 30 +
20 instead of 6,000 + 4,000. The test logic and checks stay identical; only
the scale changes.

---

## 7. Run it

From the repo root:

```bash
BASE_URL=https://your-staging-url.vercel.app \
SHOPIFY_API_SECRET=your_shopify_secret \
META_APP_SECRET=your_meta_secret \
k6 cloud load-tests/k6-10k-webhook-burst.js
```

This uploads the script and starts the run **on Grafana's infrastructure**,
not your machine. The CLI prints a URL like
`https://app.k6.io/runs/<id>` — open it to watch live VU ramp-up,
request rate, response times, and error rate as the test runs.

Total runtime per the current script: ~7 minutes per scenario (they run
concurrently), so expect the whole run to take roughly 7–8 minutes.

If you just want a smaller local sanity check first (no cloud, no token
needed, capped by your own machine's resources):

```bash
BASE_URL=https://your-staging-url.vercel.app \
SHOPIFY_API_SECRET=your_shopify_secret \
META_APP_SECRET=your_meta_secret \
k6 run load-tests/k6-10k-webhook-burst.js
```

(`k6 run` ≠ `k6 cloud` — `run` executes locally and will not reach 10k real
VUs unless your machine has serious networking/CPU headroom; use it only to
verify the script works before spending k6 Cloud VU-hours on the real run.)

---

## 8. Read the results

In the k6 Cloud run dashboard, check:

- **Checks** — should be ~100% pass (the script counts both `200` and `429`
  as "pass," since 429 under this load is expected/correct behavior, not a
  failure)
- **http_req_failed** — should stay under the 2% threshold set in the script
  (`thresholds.http_req_failed`). If it's red/failing, look at which requests
  errored — 5xx responses here mean the app broke, not just throttled.
- **http_req_duration (p95)** — should stay under 1s per the script's
  threshold. Rising latency under load is normal up to a point; a cliff
  (sudden jump from ~200ms to several seconds) suggests something is
  saturating (Vercel function concurrency, Supabase connections, Redis).
- **rate_limited_responses** (custom counter) — how many requests got 429'd.
  The limiter is keyed **per source IP** (`limit: 120` requests / `10s` per
  scope+IP), not by total VU count — so when 429s appear depends on how many
  distinct egress IPs your k6 Cloud load zone actually uses, not on crossing
  some fixed combined-VU number. VUs sharing an IP exhaust that IP's budget
  regardless of total VU count. A nonzero 429 count is the rate limiter
  working as designed; a *zero* count doesn't necessarily mean the limiter is
  broken — it may just mean your load zone has more distinct egress IPs than
  expected. If you want to verify the limiter itself in isolation, that's
  better tested by hammering from a single fixed-IP origin (e.g. one VM)
  rather than via k6 Cloud's distributed senders.

If `http_req_failed` is high with real 5xx errors (not 429s), that's a real
finding — capture the Vercel/Railway logs from that time window and the
Supabase dashboard's connection/error metrics before debugging further.

---

## 9. Clean up afterward

- If you used a disposable staging Supabase project, consider truncating the
  `webhook_events` / `conversations` / `customers` rows the test created
  (all carry `loadtest+...@example.com` / `+923009...` test-shaped data, easy
  to filter and delete).
- Stop the k6 Cloud run early any time from the dashboard (`Stop test`) if
  you see real errors and want to halt before the full ~7 minutes completes.

---

## Quick reference — full command

```bash
k6 login cloud --token <TOKEN>            # one-time

BASE_URL=https://staging.example.com \
SHOPIFY_API_SECRET=... \
META_APP_SECRET=... \
k6 cloud load-tests/k6-10k-webhook-burst.js
```
