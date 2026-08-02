# Automation Rules Master Guide

Operator + developer reference for **Automations Master Control**: per-rule schedules, the Automation Clock, and external analytics/export.

## Quick map

| Surface | Path |
|---------|------|
| Rule builder (events + schedule) | `/automations` |
| Global scanner intervals | `/settings/automation-clock` |
| Live activity feed | `/settings/automation-activity` |
| Analytics + export | `/settings/automation-analytics` |
| Seeded recipes SQL | `supabase/migrations/20250101001900_automation_recipes.sql` |
| Schedule schema | `supabase/migrations/20260802060000_automation_schedule_control.sql` |
| Sync interval columns | `supabase/migrations/20260802070000_automation_clock_sync_intervals.sql` |

---

## 1. Seeded recipes (defaults)

All seeded rules start **inactive**. Enable them from `/automations` after reviewing templates.

| Rule | Trigger | Built-in action delay | Notes |
|------|---------|----------------------|--------|
| COD order confirmation request | `order.created` | wait **5 min** → WA | Condition: `payment_method=cod` |
| No confirmation after 24h | `order.no_confirmation_24h` | none | Fired by hourly scan when order >24h |
| Shipment booked notification | `shipment.booked` | none | On book-courier |
| Out for delivery reminder | `shipment.out_for_delivery` | none | Wired from courier status apply |
| Post-delivery review request | `shipment.delivered` | wait **1440 min (24h)** → ManyChat | Wired from courier status apply |
| Failed delivery attempt follow-up | `shipment.failed_attempt` | none | Wired from courier status apply |
| Abandoned checkout reminder | `cart.abandoned` | wait **120 min** → WA | Fired by cart scan (idle >2h) |

---

## 2. Per-rule schedule (Automations panel)

On **New rule** / **Edit**, use the **Schedule** card:

| Field | Values | Meaning |
|-------|--------|---------|
| **Active** | on/off | Master enable for the rule |
| **Schedule mode** | Event / Hourly / Daily | When the rule may run |
| **Schedule time** | `HH:MM` | Daily: fire at that local time. Hourly: fire when local minute matches `MM` |
| **Timezone** | e.g. `Asia/Karachi` | Local clock for schedule + active hours |
| **Active hours** | optional `HH:MM`–`HH:MM` | For **event** mode: skip runs outside this window |
| **Description** | free text | Operator notes |

### Mode behavior

- **Event** — classic trigger enqueue (`order.created`, `shipment.booked`, …). Active hours (if set) gate execution.
- **Hourly** — worker `automation-schedule-tick` (every minute) fires the rule once per due hour when local minutes match `schedule_time`’s minute.
- **Daily** — same tick fires once per day at exact `schedule_time`.

Scheduled fires resolve entities from the rule’s trigger (same scans as event recipes where applicable). `notify_team`-only action lists can run without an entity.

### Operator checklist

1. Open `/automations` → Edit rule (or New rule).
2. Set trigger, conditions, actions.
3. Set Schedule mode + time + timezone; toggle **Active**.
4. Save → **View runs** after the next due slot / test event.
5. Confirm WA templates / ManyChat flow namespaces exist.

---

## 3. Automation Clock (global intervals)

Settings → **Automation Clock** (`/settings/automation-clock`) edits the singleton `automation_clock_settings`.

### Data sync intervals

| Setting | Default | Effect |
|---------|---------|--------|
| Courier tracking poll (minutes) | 180 (3h) | PostEx / Leopards active status poll |
| Inbox catch-up (minutes) | 15 | Re-enqueue stranded WhatsApp / ManyChat webhooks |
| Meta Ads insights (minutes) | 180 (3h) | Enqueue insights-sync for connected ad accounts |
| Shopify reconcile time + timezone | 02:00 UTC | Nightly Shopify reconcile-scan |

Allowed sync minute values: **15, 30, 60, 180, 360, 720, 1440**. Saving enqueues `automation-clock-reload` so the worker upserts BullMQ schedulers without redeploy. Integrations “Sync now” remains a one-shot pull.

### Scanner intervals

| Setting | Default | Effect |
|---------|---------|--------|
| No-confirmation scan (minutes) | 60 | How often stuck `new`/`confirming` orders are scanned |
| Abandoned-cart scan (minutes) | 30 | How often idle checkouts are scanned |
| Fulfillment sweep (minutes) | 15 | Reminder / delivery-status sweep |
| Stranded webhook sweep (minutes) | 10 | Re-enqueue stuck `webhook_events` (all providers) |
| Daily summary time + timezone | 17:00 UTC | WhatsApp ops summary |
| Schedule tick enabled | true | Enables hourly/daily rule evaluation |

Allowed scanner minute values: **5, 10, 15, 30, 60**.

---

## 4. Related live intervals (not editable on Automation Clock)

| Job | Cron | Interval |
|-----|------|----------|
| Meta token refresh | `0 3 * * *` | Daily 03:00 (security / token expiry) |
| Vercel worker wake | `0 6 * * *` | Daily 06:00 (Hobby) |

Fulfillment reminders: **24h** / **48h** no-reply; reconsideration **24h** after first NO. Business eligibility windows (24h no-confirm, 2h cart idle, Meta `last_30d` lookback) stay hardcoded.

---

## 5. External data APIs

Authenticate as a logged-in workspace user (session cookie) or call from the app UI.

### Live feed (near real-time)

```bash
curl -sS "$APP_URL/api/automation-activity?from=2026-08-01T00:00:00.000Z&to=2026-08-02T00:00:00.000Z" \
  -H "Cookie: $SESSION_COOKIE"
```

Optional: `cursor` for pagination. UI polls ~every 20s (“per second” ops view = live feed, not 1Hz storage).

### Analytics rollups

```bash
# Daily
curl -sS "$APP_URL/api/automations/analytics?granularity=day&from=2026-08-01&to=2026-08-31"

# Hourly
curl -sS "$APP_URL/api/automations/analytics?granularity=hour&from=2026-08-02T00:00:00.000Z&to=2026-08-02T23:59:59.999Z"

# Per action / status
curl -sS "$APP_URL/api/automations/analytics?granularity=action&from=2026-08-01&to=2026-08-31&ruleId=<uuid>"

# Include fulfillment events
curl -sS "$APP_URL/api/automations/analytics?granularity=day&from=2026-08-01&to=2026-08-31&include=fulfillment"
```

### Export CSV / XLSX

```bash
curl -sS -OJ "$APP_URL/api/automations/export?format=csv&granularity=day&from=2026-08-01&to=2026-08-31"
curl -sS -OJ "$APP_URL/api/automations/export?format=xlsx&granularity=hour&from=2026-08-02T00:00:00.000Z&to=2026-08-02T23:59:59.999Z"
```

Or use **Export** on `/settings/automation-analytics`.

### Clock settings

```bash
curl -sS "$APP_URL/api/settings/automation-clock"
curl -sS -X PATCH "$APP_URL/api/settings/automation-clock" \
  -H "Content-Type: application/json" \
  -d '{"no_confirmation_scan_minutes":60,"abandoned_cart_scan_minutes":30}'
```

(`automations.edit` required for PATCH.)

---

## 6. Delivery trigger wiring

Courier status apply (Leopards / PostEx webhooks + tracking poll) enqueues:

- `shipment.out_for_delivery`
- `shipment.delivered`
- `shipment.failed_attempt`

when the order status legally transitions to those values. Enable the matching recipes on `/automations` to send WA / create tasks.

---

## 7. Action types (universal)

`send_wa_template` · `trigger_manychat_flow` · `add_tag` · `change_status` · `notify_team` · `create_task` · `wait`

Condition operators: exact match and `<field>_in` arrays. Fields: payment method, channel, status, shipping city, courier, total.

---

## 8. Verification checklist

- [ ] Migration `20260802060000_automation_schedule_control` applied
- [ ] Migration `20260802070000_automation_clock_sync_intervals` applied
- [ ] Clock settings row readable at `/settings/automation-clock`
- [ ] Change Courier / Meta / Inbox / Shopify timings → worker reload applies new crons
- [ ] Edit a rule: set Daily `09:00` `Asia/Karachi`, activate, confirm next due appears
- [ ] Enable “Shipment booked notification”, book a test order → run log success
- [ ] Analytics day/hour/action return rows; CSV/XLSX download opens
- [ ] Activity feed shows new runs within ~20s
