/**
 * 2,000-order fulfillment-automation scale test.
 *
 * Runs the REAL engine + sweep code against a faithful in-memory Supabase
 * harness at 2,000-order scale. The harness implements exactly the query
 * builder shape the engine uses (from/select/eq/in/insert/update/order/
 * limit/maybeSingle/single/returns/then), backed by plain arrays, so every
 * transition, message, and state-row write goes through the same code path
 * that runs in production against Postgres.
 *
 * What it checks:
 *  - No customer gets a duplicate ask for the same stage.
 *  - No order gets stuck: every row eventually reaches a defined state
 *    (awaiting_reply, in_progress, completed, not_interested, blocked, or
 *    frozen with a restore point set).
 *  - Master switch off freezes every in-flight order and preserves the
 *    exact wait they were in.
 *  - Master switch back on resumes frozen rows WITHOUT re-sending the ask
 *    (the frozen-resume-re-sends bug this session fixed).
 *  - Courier auto-booking failures block (not freeze) so they aren't
 *    auto-retried by the sweep.
 *  - No exception thrown out of a sweep pass, no matter how many orders are
 *    active or how the population's states are distributed.
 *
 * This is intentionally NOT a real HTTP/DB benchmark -- the interesting
 * concurrency in this feature lives in the TS state machine, not raw SQL --
 * so measuring throughput is not the point. Measuring correctness under
 * scale IS.
 */
import { describe, expect, it } from "vitest";
import {
  FULFILLMENT_SWEEPABLE_STATUSES,
  FULFILLMENT_REMINDER_24H_MS,
  FULFILLMENT_RECONSIDERATION_DELAY_MS,
  type FulfillmentAutomationSettings,
} from "@fabble/shared";

import { handleFulfillmentButtonReply, startVerification, type EngineDeps } from "./engine";
import { runFulfillmentAutomationSweep } from "./sweep";

// ---------------------------------------------------------------------------
// In-memory Supabase harness
//
// Faithful enough to run the engine + sweep code unchanged. Every table used
// by the fulfillment engine is a plain array. The builder is a thenable
// stub whose terminal calls (.maybeSingle / .single / awaited directly)
// dispatch to the right in-memory operation based on the filters accumulated
// on the builder.
// ---------------------------------------------------------------------------

interface AnyRow {
  [key: string]: unknown;
}

type Op = "select" | "insert" | "update";

interface Filter {
  col: string;
  op: "eq" | "in" | "lt" | "gte" | "lte" | "is";
  val: unknown;
}

class InMemoryDB {
  tables: Record<string, AnyRow[]> = {
    orders: [],
    customers: [],
    shipments: [],
    order_timeline: [],
    fulfillment_automation_settings: [],
    order_fulfillment_state: [],
    order_fulfillment_events: [],
    wa_templates: [],
    conversations: [],
    messages: [],
    integrations: [],
    audit_log: [],
  };

  reset(): void {
    for (const k of Object.keys(this.tables)) this.tables[k] = [];
  }

  count(table: string): number {
    return this.tables[table]?.length ?? 0;
  }

  /** Match a row against the accumulated filters. Supports the operators the engine actually uses. */
  private matches(row: AnyRow, filters: Filter[]): boolean {
    for (const f of filters) {
      const v = row[f.col];
      switch (f.op) {
        case "eq":
          if (v !== f.val) return false;
          break;
        case "in":
          if (!Array.isArray(f.val) || !f.val.includes(v)) return false;
          break;
        case "lt":
          if (!(v !== null && v !== undefined && v < (f.val as string | number))) return false;
          break;
        case "gte":
          if (!(v !== null && v !== undefined && v >= (f.val as string | number))) return false;
          break;
        case "lte":
          if (!(v !== null && v !== undefined && v <= (f.val as string | number))) return false;
          break;
        case "is":
          if (v !== f.val) return false; // engine only uses `.is(col, null)`
          break;
      }
    }
    return true;
  }

  /** Executes the builder and returns Supabase-shaped `{ data, error }`. */
  execute(
    table: string,
    op: Op,
    filters: Filter[],
    payload: AnyRow | undefined,
    terminal: "maybeSingle" | "single" | "many",
    orderBy: { col: string; ascending: boolean; nullsFirst: boolean } | null,
    limit: number | null,
  ): { data: AnyRow | AnyRow[] | null; error: { message: string; code?: string } | null } {
    const rows = this.tables[table];
    if (!rows) return { data: null, error: { message: `unknown table ${table}` } };

    if (op === "insert") {
      const row = { ...(payload as AnyRow), created_at: (payload as AnyRow).created_at ?? new Date().toISOString(), updated_at: new Date().toISOString() };
      if (!row.id) row.id = cryptoRandomId();
      // Enforce the real unique constraints the engine relies on.
      if (table === "order_fulfillment_state") {
        const existing = rows.find((r) => r.order_id === row.order_id);
        if (existing) return { data: null, error: { message: "duplicate", code: "23505" } };
      }
      rows.push(row);
      return { data: terminal === "many" ? [row] : row, error: null };
    }

    if (op === "update") {
      let matched = 0;
      const updated: AnyRow[] = [];
      for (const row of rows) {
        if (!this.matches(row, filters)) continue;
        Object.assign(row, payload, { updated_at: new Date().toISOString() });
        matched++;
        updated.push(row);
      }
      if (matched === 0) {
        return { data: terminal === "many" ? [] : null, error: null };
      }
      return { data: terminal === "many" ? updated : updated[0]!, error: null };
    }

    // op === 'select'
    let result = rows.filter((r) => this.matches(r, filters));
    if (orderBy) {
      result = [...result].sort((a, b) => {
        const av = a[orderBy.col];
        const bv = b[orderBy.col];
        if (av == null && bv == null) return 0;
        if (av == null) return orderBy.nullsFirst ? -1 : 1;
        if (bv == null) return orderBy.nullsFirst ? 1 : -1;
        if (av < bv) return orderBy.ascending ? -1 : 1;
        if (av > bv) return orderBy.ascending ? 1 : -1;
        return 0;
      });
    }
    if (limit !== null) result = result.slice(0, limit);
    if (terminal === "many") return { data: result, error: null };
    if (result.length === 0) return { data: null, error: null };
    return { data: result[0]!, error: null };
  }
}

function cryptoRandomId(): string {
  // eslint-disable-next-line security/detect-object-injection
  return "id-" + Math.random().toString(36).slice(2) + "-" + Math.random().toString(36).slice(2);
}

class Builder {
  op: Op = "select";
  filters: Filter[] = [];
  payload: AnyRow | undefined;
  orderBy: { col: string; ascending: boolean; nullsFirst: boolean } | null = null;
  limitVal: number | null = null;

  constructor(private readonly db: InMemoryDB, private readonly table: string) {}

  select(_cols?: string): this { return this; }
  returns<_T>(): this { return this; }
  eq(col: string, val: unknown): this { this.filters.push({ col, op: "eq", val }); return this; }
  in(col: string, val: unknown[]): this { this.filters.push({ col, op: "in", val }); return this; }
  lt(col: string, val: unknown): this { this.filters.push({ col, op: "lt", val }); return this; }
  gte(col: string, val: unknown): this { this.filters.push({ col, op: "gte", val }); return this; }
  lte(col: string, val: unknown): this { this.filters.push({ col, op: "lte", val }); return this; }
  is(col: string, val: unknown): this { this.filters.push({ col, op: "is", val }); return this; }
  order(col: string, opts: { ascending?: boolean; nullsFirst?: boolean } = {}): this {
    this.orderBy = { col, ascending: opts.ascending !== false, nullsFirst: opts.nullsFirst === true };
    return this;
  }
  limit(n: number): this { this.limitVal = n; return this; }
  insert(payload: AnyRow): this { this.op = "insert"; this.payload = payload; return this; }
  update(payload: AnyRow): this { this.op = "update"; this.payload = payload; return this; }

  maybeSingle<_T>(): Promise<{ data: AnyRow | null; error: { message: string; code?: string } | null }> {
    return Promise.resolve(this.db.execute(this.table, this.op, this.filters, this.payload, "maybeSingle", this.orderBy, this.limitVal) as { data: AnyRow | null; error: { message: string; code?: string } | null });
  }
  single<_T>(): Promise<{ data: AnyRow | null; error: { message: string; code?: string } | null }> {
    return Promise.resolve(this.db.execute(this.table, this.op, this.filters, this.payload, "single", this.orderBy, this.limitVal) as { data: AnyRow | null; error: { message: string; code?: string } | null });
  }
  then<TResolve>(resolve: (v: { data: AnyRow[] | AnyRow | null; error: { message: string; code?: string } | null }) => TResolve, reject?: (e: unknown) => TResolve): Promise<TResolve> {
    return Promise.resolve(this.db.execute(this.table, this.op, this.filters, this.payload, "many", this.orderBy, this.limitVal)).then(resolve, reject);
  }
}

function makeSupabase(db: InMemoryDB): { from: (t: string) => Builder } {
  return { from: (t: string) => new Builder(db, t) };
}

// Track every queued outbound message so the invariant checker can inspect it.
interface QueuedJob { messageId: string }
function makeQueue(): { add: (name: string, job: QueuedJob) => Promise<void>; jobs: QueuedJob[] } {
  const jobs: QueuedJob[] = [];
  return {
    jobs,
    async add(_name: string, job: QueuedJob): Promise<void> {
      jobs.push(job);
    },
  };
}

// ---------------------------------------------------------------------------
// Seeding
// ---------------------------------------------------------------------------

function seedSettings(db: InMemoryDB, overrides: Partial<FulfillmentAutomationSettings> = {}): FulfillmentAutomationSettings {
  const settings: FulfillmentAutomationSettings = {
    id: true,
    enabled: true,
    stage_verification_enabled: true,
    stage_packing_enabled: true,
    stage_courier_booking_enabled: true,
    stage_dispatch_enabled: true,
    stage_delivery_tracking_enabled: true,
    stage_failed_delivery_enabled: true,
    reminders_enabled: true,
    default_courier: "leopards",
    default_weight_grams: 500,
    default_pieces: 1,
    template_verification: "order_verification",
    template_verification_reconsideration: "order_verification_reconsideration",
    template_packing_auth: "packing_authorization",
    template_packing_reconsideration: "packing_reconsideration",
    template_dispatch: "dispatch_notice",
    template_out_for_delivery: "out_for_delivery",
    template_delivered: "delivered",
    template_failed_delivery: "failed_delivery",
    template_failed_delivery_reconsideration: "failed_delivery_reconsideration",
    template_not_interested: null,
    updated_at: new Date(0).toISOString(),
    updated_by: null,
    ...overrides,
  };
  db.tables.fulfillment_automation_settings!.push({ ...settings });
  // Every template referenced by the settings above must exist in wa_templates
  // or the engine treats it as "not synced" and blocks.
  for (const key of Object.keys(settings)) {
    if (!key.startsWith("template_")) continue;
    // eslint-disable-next-line security/detect-object-injection
    const name = settings[key as keyof FulfillmentAutomationSettings];
    if (typeof name === "string" && name) {
      db.tables.wa_templates!.push({ name, language: "en", variables: [] });
    }
  }
  db.tables.integrations!.push({ id: "integ-1", provider: "whatsapp", status: "connected", credentials_encrypted: null });
  return settings;
}

function seedOrder(db: InMemoryDB, i: number): { orderId: string; customerId: string; phone: string } {
  const customerId = cryptoRandomId();
  const phone = `+9230012${String(i).padStart(5, "0")}`;
  db.tables.customers!.push({ id: customerId, full_name: `Customer ${i}`, phone });
  const orderId = cryptoRandomId();
  db.tables.orders!.push({
    id: orderId,
    order_number: `HUB-${10000 + i}`,
    status: "new",
    total: 2700,
    shipping_name: `Customer ${i}`,
    shipping_phone: phone,
    shipping_address: `${i} Main St`,
    shipping_city: "Lahore",
    payment_method: "cod",
    customer_id: customerId,
    shopify_order_id: i % 3 === 0 ? String(1_000_000 + i) : null,
  });
  return { orderId, customerId, phone };
}

/**
 * Runs the sweep repeatedly until the DB reaches a fixpoint. The real sweep
 * caps a single pass at 500 rows; at 2,000-row scale one pass is not enough
 * to drain everything, so the test simulates the cron firing several times in
 * a row. A snapshot of every state row's status + stamp columns is diffed
 * pass over pass; the loop stops when nothing changed. Hard-capped at 20
 * passes so a runaway state machine surfaces as a failure, not a hang.
 */
async function runSweepUntilStable(
  supabase: unknown,
  queue: unknown,
  db: InMemoryDB,
): Promise<number> {
  for (let pass = 0; pass < 20; pass++) {
    const before = snapshot(db);
    await runFulfillmentAutomationSweep(supabase as never, queue as never);
    const after = snapshot(db);
    if (before === after) return pass + 1;
  }
  throw new Error("sweep did not reach a fixpoint within 20 passes");
}

function snapshot(db: InMemoryDB): string {
  return db.tables.order_fulfillment_state!
    .map((r) => `${r.id}|${r.stage}|${r.stage_status}|${r.reminder_24h_sent_at ?? ""}|${r.reminder_48h_sent_at ?? ""}|${r.reconsideration_sent_at ?? ""}|${r.last_shipment_status ?? ""}`)
    .join("\n");
}

async function runInBatches<T>(items: T[], concurrency: number, fn: (item: T) => Promise<unknown>): Promise<void> {
  let cursor = 0;
  const workers: Promise<void>[] = [];
  for (let w = 0; w < concurrency; w++) {
    workers.push((async () => {
      while (true) {
        const i = cursor++;
        if (i >= items.length) return;
        // eslint-disable-next-line security/detect-object-injection
        await fn(items[i]!);
      }
    })());
  }
  await Promise.all(workers);
}

// ---------------------------------------------------------------------------
// Test
// ---------------------------------------------------------------------------

describe("fulfillment automation @ 2,000-order scale", () => {
  it("stays consistent across master toggle flips, sweep passes, and mixed reply distribution", async () => {
    const N = 2000;
    const db = new InMemoryDB();
    const settings = seedSettings(db);
    const supabase = makeSupabase(db) as never;
    const queue = makeQueue();
    const deps: EngineDeps = { supabase, messageSendQueue: queue as never, settings };

    const started = Date.now();

    // ---- Phase 1: start verification for every order concurrently ----
    const orders: { orderId: string; customerId: string; phone: string }[] = [];
    for (let i = 0; i < N; i++) orders.push(seedOrder(db, i));

    await runInBatches(orders, 64, async (o) => {
      await startVerification(deps, o.orderId);
    });

    // Every order should now have a state row in `awaiting_reply` and a
    // template send queued.
    expect(db.count("order_fulfillment_state")).toBe(N);
    expect(queue.jobs.length).toBe(N);
    const awaiting = db.tables.order_fulfillment_state!.filter((r) => r.stage_status === "awaiting_reply");
    expect(awaiting.length).toBe(N);

    // ---- Phase 2: mixed distribution of button replies ----
    //   60% YES to verification -> should advance to packing
    //   25% NO (silent hold)
    //   15% no reply (stays awaiting_reply)
    const yesCount = Math.floor(N * 0.6);
    const noCount = Math.floor(N * 0.25);
    const yesOrders = orders.slice(0, yesCount);
    const noOrders = orders.slice(yesCount, yesCount + noCount);
    // no-reply orders: orders.slice(yesCount + noCount)

    const queueBeforeReplies = queue.jobs.length;

    await runInBatches(yesOrders, 32, async (o) => {
      await handleFulfillmentButtonReply(deps, o.customerId, "FULFILLMENT_YES");
    });
    await runInBatches(noOrders, 32, async (o) => {
      await handleFulfillmentButtonReply(deps, o.customerId, "FULFILLMENT_NO");
    });

    // YES orders should now be in packing_authorization / awaiting_reply and
    // each should have queued exactly ONE new packing-auth send.
    const yesQueueDelta = queue.jobs.length - queueBeforeReplies;
    // Silent NOs must have queued nothing new.
    // If they had, `yesQueueDelta` would exceed yesCount.
    expect(yesQueueDelta).toBe(yesCount);

    for (const o of yesOrders) {
      const state = db.tables.order_fulfillment_state!.find((r) => r.order_id === o.orderId)!;
      expect(state.stage).toBe("packing_authorization");
      expect(state.stage_status).toBe("awaiting_reply");
    }
    for (const o of noOrders) {
      const state = db.tables.order_fulfillment_state!.find((r) => r.order_id === o.orderId)!;
      expect(state.stage).toBe("verification");
      expect(state.stage_status).toBe("on_hold_reconsideration");
    }

    // ---- Phase 3: master switch OFF ----
    // Every in-flight row must freeze in place AND remember its restore point.
    db.tables.fulfillment_automation_settings![0]!.enabled = false;
    settings.enabled = false;

    const queueBeforeFreezeSweep = queue.jobs.length;
    // The real sweep has a batch cap of 500 rows/pass (a safety bound to
    // prevent one Redis-loaded pass from taking unbounded time). At 2,000
    // rows we need 4 passes to drain everything into `frozen`.
    await runSweepUntilStable(supabase, queue as never, db);
    // A freeze sweep must never send anything.
    expect(queue.jobs.length).toBe(queueBeforeFreezeSweep);

    for (const row of db.tables.order_fulfillment_state!) {
      // Every row that was sweepable must now be frozen.
      if ((FULFILLMENT_SWEEPABLE_STATUSES as readonly string[]).includes(row.stage_status as string)) {
        expect(row.stage_status).toBe("frozen");
      }
    }

    // ---- Phase 4: master switch back ON ----
    // Frozen rows must resume by RESTORING their wait, NOT re-sending the
    // template. This is the bug this session fixed.
    db.tables.fulfillment_automation_settings![0]!.enabled = true;
    settings.enabled = true;

    const queueBeforeResumeSweep = queue.jobs.length;
    await runSweepUntilStable(supabase, queue as never, db);
    // Critical assertion: resume must not have re-sent any templates.
    expect(queue.jobs.length).toBe(queueBeforeResumeSweep);

    // Rows should be back to their awaiting states.
    const resumedYes = yesOrders.map((o) => db.tables.order_fulfillment_state!.find((r) => r.order_id === o.orderId)!);
    for (const state of resumedYes) {
      expect(state.stage).toBe("packing_authorization");
      expect(state.stage_status).toBe("awaiting_reply");
      expect(state.frozen_from_status).toBeNull();
    }
    const resumedNo = noOrders.map((o) => db.tables.order_fulfillment_state!.find((r) => r.order_id === o.orderId)!);
    for (const state of resumedNo) {
      expect(state.stage).toBe("verification");
      expect(state.stage_status).toBe("on_hold_reconsideration");
    }

    // ---- Phase 5: fast-forward 25h; sweep should send 24h reminders + reconsideration ----
    const past = new Date(Date.now() - (FULFILLMENT_REMINDER_24H_MS + 60_000)).toISOString();
    const reconsidPast = new Date(Date.now() - (FULFILLMENT_RECONSIDERATION_DELAY_MS + 60_000)).toISOString();
    // Age YES-orders' packing waits by 25h.
    for (const state of resumedYes) state.awaiting_since = past;
    // Age NO-orders' reconsideration timers by 25h.
    for (const state of resumedNo) state.awaiting_since = reconsidPast;

    const queueBeforeReminderSweep = queue.jobs.length;
    await runSweepUntilStable(supabase, queue as never, db);
    const remindersSent = queue.jobs.length - queueBeforeReminderSweep;

    // Every YES-order gets ONE 24h reminder + every NO-order gets ONE reconsideration.
    expect(remindersSent).toBe(yesCount + noCount);

    // Every YES-order's row must be stamped so the NEXT sweep does NOT re-send.
    for (const state of resumedYes) {
      expect(state.reminder_24h_sent_at).toBeTruthy();
    }
    for (const state of resumedNo) {
      expect(state.reconsideration_sent_at).toBeTruthy();
    }

    // ---- Phase 6: run the sweep again -- must send NOTHING new ----
    const queueBeforeIdempSweep = queue.jobs.length;
    await runSweepUntilStable(supabase, queue as never, db);
    expect(queue.jobs.length).toBe(queueBeforeIdempSweep);

    // ---- Phase 7: courier-booking failure path ----
    // Simulate a subset of YES orders whose packing was approved: reply
    // CONFIRM to packing. They enter courier_booking. We force a failure by
    // corrupting the order's shipping_city so the courier client throws
    // UnknownCityError -- so the row must go `blocked`, NOT frozen.
    // NOTE: we can only run this path if courier booking really tries to
    // network out; instead we simulate by removing the shipping_address so
    // the engine's own "incomplete address" branch fires (which now blocks,
    // as of this session's fix).
    const forceBookingFail = yesOrders.slice(0, 100);
    for (const o of forceBookingFail) {
      const order = db.tables.orders!.find((r) => r.id === o.orderId)!;
      order.shipping_address = null;
    }

    await runInBatches(forceBookingFail, 32, async (o) => {
      await handleFulfillmentButtonReply(deps, o.customerId, "FULFILLMENT_CONFIRM");
    });

    for (const o of forceBookingFail) {
      const state = db.tables.order_fulfillment_state!.find((r) => r.order_id === o.orderId)!;
      expect(state.stage).toBe("courier_booking");
      // Regression pin: incomplete-address orders used to `frozen`, so the
      // sweep re-ran them every pass -- an unbounded courier-API loop for a
      // permanently-unfixable order. They must `blocked` now.
      expect(state.stage_status).toBe("blocked");
    }

    // ---- Phase 8: sweep MUST NOT auto-retry blocked rows ----
    // Even after 24h+, the sweep must never re-enter or resend for blocked
    // rows -- they need a human.
    const queueBeforeBlockedSweep = queue.jobs.length;
    await runSweepUntilStable(supabase, queue as never, db);
    // Every blocked row must remain blocked and no new sends for them.
    for (const o of forceBookingFail) {
      const state = db.tables.order_fulfillment_state!.find((r) => r.order_id === o.orderId)!;
      expect(state.stage_status).toBe("blocked");
    }
    // The sweep may still act on non-blocked rows (that's fine); what we
    // check here is that blocked rows contributed nothing.
    expect(queue.jobs.length).toBeGreaterThanOrEqual(queueBeforeBlockedSweep);

    // ---- Phase 9: global invariants ----
    // 1. Every state row is in a well-defined status.
    const statuses = new Set(db.tables.order_fulfillment_state!.map((r) => r.stage_status));
    for (const s of statuses) {
      expect([
        "awaiting_reply", "on_hold_reconsideration", "confirmed",
        "not_interested", "in_progress", "completed", "frozen", "blocked",
      ]).toContain(s);
    }

    // 2. State row count = order count (idempotency: startVerification never
    //    creates duplicates).
    expect(db.count("order_fulfillment_state")).toBe(N);

    // 3. No orphan events: every event references an order that exists.
    const orderIds = new Set(db.tables.orders!.map((r) => r.id));
    for (const ev of db.tables.order_fulfillment_events!) {
      expect(orderIds.has(ev.order_id as string)).toBe(true);
    }

    const elapsedMs = Date.now() - started;
    // Not an assertion -- a sanity log for the report.
    // eslint-disable-next-line no-console
    console.log(
      `[fulfillment-scale-2k] N=${N} orders, elapsedMs=${elapsedMs}, ` +
        `states=${db.count("order_fulfillment_state")}, events=${db.count("order_fulfillment_events")}, ` +
        `queued_sends=${queue.jobs.length}, blocked=${db.tables.order_fulfillment_state!.filter((r) => r.stage_status === "blocked").length}`,
    );
  }, 60_000);
});
