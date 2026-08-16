"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  AUTOMATION_CLOCK_INTERVAL_MINUTES,
  AUTOMATION_SYNC_INTERVAL_MINUTES,
  AUTOMATION_SYNC_MODES,
  DEFAULT_AUTOMATION_CLOCK_SETTINGS,
  formatClockIntervalLabel,
  type AutomationClockSettings,
  type AutomationSyncMode,
} from "@fabble/shared";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

type FormState = Omit<AutomationClockSettings, "id" | "updated_at" | "updated_by">;

/**
 * Every job "Run now" can fire, mirroring the allow-list in
 * apps/web/src/app/api/settings/automation-clock/run-now/route.ts. Kept in
 * sync manually rather than importing from the route (a client component
 * can't import route.ts) -- the route re-validates `kind` itself either way,
 * so a drift here just means a button 400s, not a security gap.
 *
 * `customerFacing: true` jobs can enqueue automation actions that message a
 * real customer (e.g. a WhatsApp send) -- those get a confirmation dialog
 * before the request goes out.
 */
const RUN_NOW_JOBS = {
  "courier-tracking-poll": { label: "Courier tracking poll", customerFacing: false },
  "inbox-sync": { label: "Inbox catch-up", customerFacing: false },
  "shopify-sync": { label: "Shopify catch-up", customerFacing: false },
  "meta-insights-scan": { label: "Meta Ads insights", customerFacing: false },
  "meta-token-refresh-scan": { label: "Meta Ads token refresh", customerFacing: false },
  "reconcile-scan": { label: "Nightly order reconcile", customerFacing: false },
  "stranded-webhook-sweep": { label: "Stranded webhook sweep", customerFacing: false },
  "automation-no-confirmation-scan": { label: "No-confirmation scan", customerFacing: true },
  "cart-abandoned-scan": { label: "Abandoned-cart scan", customerFacing: true },
  "fulfillment-automation-sweep": { label: "Fulfillment sweep", customerFacing: true },
  "automation-schedule-tick": { label: "Hourly/daily schedule tick", customerFacing: true },
  "daily-summary": { label: "Daily summary", customerFacing: true },
} as const;

type RunNowKind = keyof typeof RUN_NOW_JOBS;

// Map lookup (rather than bracket-indexing RUN_NOW_JOBS with a runtime
// variable) so the toast message below doesn't trip
// security/detect-object-injection.
const RUN_NOW_JOB_BY_KIND = new Map(Object.entries(RUN_NOW_JOBS)) as Map<
  RunNowKind,
  (typeof RUN_NOW_JOBS)[RunNowKind]
>;

/** Enqueues one job immediately via the run-now route, bypassing its cron wait. */
function useRunNow() {
  const [pending, setPending] = React.useState<RunNowKind | null>(null);
  const [result, setResult] = React.useState<{ kind: RunNowKind; ok: boolean; message: string } | null>(null);
  const [confirmKind, setConfirmKind] = React.useState<RunNowKind | null>(null);

  async function fire(kind: RunNowKind, confirmed: boolean) {
    setPending(kind);
    setResult(null);
    try {
      const res = await fetch("/api/settings/automation-clock/run-now", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, confirmed }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setResult({ kind, ok: false, message: json?.error?.message ?? "Failed to enqueue." });
        return;
      }
      setResult({ kind, ok: true, message: "Enqueued — check System Health or the worker log shortly." });
      toast.success(`${RUN_NOW_JOB_BY_KIND.get(kind)?.label ?? kind} enqueued.`);
    } catch {
      setResult({ kind, ok: false, message: "Network error." });
    } finally {
      setPending(null);
    }
  }

  function runNow(kind: RunNowKind) {
    if (RUN_NOW_JOBS[kind].customerFacing) {
      setConfirmKind(kind);
      return;
    }
    void fire(kind, false);
  }

  return { pending, result, confirmKind, setConfirmKind, runNow, fire };
}

function toFormState(settings: Partial<AutomationClockSettings> | null | undefined): FormState {
  const merged = { ...DEFAULT_AUTOMATION_CLOCK_SETTINGS, ...(settings ?? {}) };
  return {
    no_confirmation_scan_minutes: merged.no_confirmation_scan_minutes,
    abandoned_cart_scan_minutes: merged.abandoned_cart_scan_minutes,
    fulfillment_sweep_minutes: merged.fulfillment_sweep_minutes,
    stranded_webhook_sweep_minutes: merged.stranded_webhook_sweep_minutes,
    daily_summary_time: merged.daily_summary_time,
    daily_summary_timezone: merged.daily_summary_timezone,
    schedule_tick_enabled: merged.schedule_tick_enabled,
    courier_sync_mode: merged.courier_sync_mode,
    courier_poll_minutes: merged.courier_poll_minutes,
    meta_insights_minutes: merged.meta_insights_minutes,
    meta_insights_time_1: merged.meta_insights_time_1,
    meta_insights_time_2: merged.meta_insights_time_2,
    meta_insights_timezone: merged.meta_insights_timezone,
    shopify_sync_mode: merged.shopify_sync_mode,
    shopify_reconcile_time: merged.shopify_reconcile_time,
    shopify_reconcile_timezone: merged.shopify_reconcile_timezone,
    inbox_sync_mode: merged.inbox_sync_mode,
    inbox_sync_minutes: merged.inbox_sync_minutes,
  };
}

export function AutomationClockForm() {
  const [form, setForm] = React.useState<FormState>({ ...DEFAULT_AUTOMATION_CLOCK_SETTINGS });
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [ok, setOk] = React.useState<string | null>(null);
  const [migrationRequired, setMigrationRequired] = React.useState(false);
  const runNow = useRunNow();

  React.useEffect(() => {
    fetch("/api/settings/automation-clock")
      .then((r) => r.json())
      .then((json) => {
        if (json.settings) {
          setForm(toFormState(json.settings));
        }
        setMigrationRequired(!!json.migration_required);
      })
      .catch(() => setError("Failed to load clock settings."))
      .finally(() => setLoading(false));
  }, []);

  async function handleSave(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setOk(null);
    try {
      const res = await fetch("/api/settings/automation-clock", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setError(json?.error?.message ?? "Failed to save.");
        return;
      }
      setOk("Saved. Worker will reload scanners and data-sync jobs shortly.");
      toast.success("Automation clock settings saved.");
      if (json.settings) {
        setForm(toFormState(json.settings));
      }
    } catch {
      setError("Network error.");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }

  return (
    <form onSubmit={handleSave} className="space-y-4">
      {migrationRequired && (
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Migration required</CardTitle>
            <CardDescription>
              Apply `20260802060000_automation_schedule_control` (and sync intervals migration) so
              clock settings persist. Showing defaults until then.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Data sync</CardTitle>
          <CardDescription>
            Inbox, Courier, and Shopify default to Always live (activity only, idle when quiet). Meta
            Ads insights pull twice daily at times you set; pause/resume refreshes immediately.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <ModeSyncField
            id="courier"
            label="Courier tracking"
            mode={form.courier_sync_mode}
            minutes={Number(form.courier_poll_minutes)}
            alwaysLiveHint="Polls when a CN is booked or a courier webhook arrives (debounced)."
            intervalHint="PostEx / Leopards status fallback on a fixed cadence."
            onModeChange={(mode) => setForm((p) => ({ ...p, courier_sync_mode: mode }))}
            onMinutesChange={(n) => setForm((p) => ({ ...p, courier_poll_minutes: n }))}
            runNow={runNow}
            runNowKind="courier-tracking-poll"
          />
          <ModeSyncField
            id="inbox"
            label="Inbox catch-up"
            mode={form.inbox_sync_mode}
            minutes={Number(form.inbox_sync_minutes)}
            alwaysLiveHint="Catch-up runs when a WhatsApp message is received or sent (debounced)."
            intervalHint="Stranded WhatsApp / ManyChat webhooks on a fixed cadence."
            onModeChange={(mode) => setForm((p) => ({ ...p, inbox_sync_mode: mode }))}
            onMinutesChange={(n) => setForm((p) => ({ ...p, inbox_sync_minutes: n }))}
            runNow={runNow}
            runNowKind="inbox-sync"
          />
          <ModeSyncField
            id="shopify"
            label="Shopify catch-up"
            mode={form.shopify_sync_mode}
            minutes={null}
            alwaysLiveHint="Stranded Shopify webhook catch-up when store activity arrives."
            intervalHint="Nightly order reconcile at the time below."
            onModeChange={(mode) => setForm((p) => ({ ...p, shopify_sync_mode: mode }))}
            onMinutesChange={() => undefined}
            runNow={runNow}
            runNowKind={form.shopify_sync_mode === "always_live" ? "shopify-sync" : "reconcile-scan"}
            showIntervalSelect={false}
          />
          {form.shopify_sync_mode === "interval" && (
            <>
              <div className="space-y-2">
                <Label htmlFor="shopify-time">Shopify reconcile time</Label>
                <div className="flex gap-2">
                  <Input
                    id="shopify-time"
                    type="time"
                    value={form.shopify_reconcile_time}
                    onChange={(e) => setForm((p) => ({ ...p, shopify_reconcile_time: e.target.value }))}
                  />
                  <RunNowButton runNow={runNow} kind="reconcile-scan" />
                </div>
                <p className="text-xs text-muted-foreground">Nightly order reconcile (missed webhooks)</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="shopify-tz">Shopify reconcile timezone</Label>
                <Input
                  id="shopify-tz"
                  value={form.shopify_reconcile_timezone}
                  onChange={(e) => setForm((p) => ({ ...p, shopify_reconcile_timezone: e.target.value }))}
                />
              </div>
            </>
          )}
          <div className="space-y-2 sm:col-span-2">
            <Label>Meta Ads insights (results)</Label>
            <div className="flex flex-wrap gap-2">
              <Input
                type="time"
                aria-label="Meta insights first time"
                value={form.meta_insights_time_1}
                onChange={(e) => setForm((p) => ({ ...p, meta_insights_time_1: e.target.value }))}
              />
              <Input
                type="time"
                aria-label="Meta insights second time"
                value={form.meta_insights_time_2}
                onChange={(e) => setForm((p) => ({ ...p, meta_insights_time_2: e.target.value }))}
              />
              <Input
                className="max-w-[10rem]"
                aria-label="Meta insights timezone"
                value={form.meta_insights_timezone}
                onChange={(e) => setForm((p) => ({ ...p, meta_insights_timezone: e.target.value }))}
                placeholder="Timezone"
              />
              <RunNowButton runNow={runNow} kind="meta-insights-scan" />
            </div>
            <p className="text-xs text-muted-foreground">
              Twice daily results pull. Pause/resume (and budget changes) refresh immediately.
            </p>
          </div>
          <div className="space-y-2">
            <Label>Meta Ads token refresh</Label>
            <RunNowButton runNow={runNow} kind="meta-token-refresh-scan" />
            <p className="text-xs text-muted-foreground">Daily 03:00 scan, no interval setting</p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Scanner intervals</CardTitle>
          <CardDescription>
            Allowed values: 5, 10, 15, 30, or 60 minutes. &ldquo;Run now&rdquo; fires the job
            immediately instead of waiting for its interval — useful for testing without sitting
            through the wait. Jobs marked with a warning can message real customers, so those ask for
            confirmation first.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <IntervalField
            id="no-confirm"
            label="No-confirmation scan"
            value={Number(form.no_confirmation_scan_minutes)}
            options={AUTOMATION_CLOCK_INTERVAL_MINUTES}
            onChange={(n) => setForm((p) => ({ ...p, no_confirmation_scan_minutes: n }))}
            runNow={runNow}
            runNowKind="automation-no-confirmation-scan"
          />
          <IntervalField
            id="cart"
            label="Abandoned-cart scan"
            value={Number(form.abandoned_cart_scan_minutes)}
            options={AUTOMATION_CLOCK_INTERVAL_MINUTES}
            onChange={(n) => setForm((p) => ({ ...p, abandoned_cart_scan_minutes: n }))}
            runNow={runNow}
            runNowKind="cart-abandoned-scan"
          />
          <IntervalField
            id="fulfillment"
            label="Fulfillment sweep"
            value={Number(form.fulfillment_sweep_minutes)}
            options={AUTOMATION_CLOCK_INTERVAL_MINUTES}
            onChange={(n) => setForm((p) => ({ ...p, fulfillment_sweep_minutes: n }))}
            runNow={runNow}
            runNowKind="fulfillment-automation-sweep"
          />
          <IntervalField
            id="stranded"
            label="Stranded webhook sweep"
            value={Number(form.stranded_webhook_sweep_minutes)}
            options={AUTOMATION_CLOCK_INTERVAL_MINUTES}
            onChange={(n) => setForm((p) => ({ ...p, stranded_webhook_sweep_minutes: n }))}
            runNow={runNow}
            runNowKind="stranded-webhook-sweep"
          />
          <div className="space-y-2">
            <Label htmlFor="summary-time">Daily summary time</Label>
            <div className="flex gap-2">
              <Input
                id="summary-time"
                type="time"
                value={form.daily_summary_time}
                onChange={(e) => setForm((p) => ({ ...p, daily_summary_time: e.target.value }))}
              />
              <RunNowButton runNow={runNow} kind="daily-summary" />
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor="summary-tz">Daily summary timezone</Label>
            <Input
              id="summary-tz"
              value={form.daily_summary_timezone}
              onChange={(e) => setForm((p) => ({ ...p, daily_summary_timezone: e.target.value }))}
            />
          </div>
          <div className="flex items-center gap-2 sm:col-span-2">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.schedule_tick_enabled}
                onChange={(e) => setForm((p) => ({ ...p, schedule_tick_enabled: e.target.checked }))}
              />
              Enable hourly/daily schedule tick (every minute)
            </label>
            <RunNowButton runNow={runNow} kind="automation-schedule-tick" />
          </div>
        </CardContent>
      </Card>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {ok && <p className="text-sm text-emerald-600">{ok}</p>}

      <Button type="submit" disabled={saving || migrationRequired}>
        {saving ? "Saving…" : "Save clock settings"}
      </Button>

      {runNow.result && (
        <p className={runNow.result.ok ? "text-sm text-emerald-600" : "text-sm text-destructive"}>
          {RUN_NOW_JOBS[runNow.result.kind].label}: {runNow.result.message}
        </p>
      )}

      <Dialog open={runNow.confirmKind != null} onOpenChange={(open) => !open && runNow.setConfirmKind(null)}>
        {runNow.confirmKind && (
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                Run &ldquo;{RUN_NOW_JOBS[runNow.confirmKind].label}&rdquo; now?
              </DialogTitle>
              <DialogDescription>
                This can send real messages to real customers (e.g. a WhatsApp send from a
                matching automation rule) immediately, not on its usual schedule. Only do this if
                you mean to.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => runNow.setConfirmKind(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={() => {
                  const kind = runNow.confirmKind;
                  runNow.setConfirmKind(null);
                  if (kind) void runNow.fire(kind, true);
                }}
              >
                Yes, run it now
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </form>
  );
}

function RunNowButton({
  runNow,
  kind,
}: {
  runNow: ReturnType<typeof useRunNow>;
  kind: RunNowKind;
}) {
  const { customerFacing } = RUN_NOW_JOBS[kind];
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={runNow.pending === kind}
      onClick={() => runNow.runNow(kind)}
      title={customerFacing ? "Can message real customers — asks to confirm first" : undefined}
    >
      {runNow.pending === kind ? "Running…" : customerFacing ? "Run now ⚠" : "Run now"}
    </Button>
  );
}

function IntervalField({
  id,
  label,
  hint,
  value,
  options,
  onChange,
  runNow,
  runNowKind,
}: {
  id: string;
  label: string;
  hint?: string;
  value: number;
  options: readonly number[];
  onChange: (n: number) => void;
  runNow?: ReturnType<typeof useRunNow>;
  runNowKind?: RunNowKind;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Select id={id} value={String(value)} onChange={(e) => onChange(Number(e.target.value))}>
          {options.map((m) => (
            <option key={m} value={m}>
              {formatClockIntervalLabel(m)}
            </option>
          ))}
        </Select>
        {runNow && runNowKind && <RunNowButton runNow={runNow} kind={runNowKind} />}
      </div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function ModeSyncField({
  id,
  label,
  mode,
  minutes,
  alwaysLiveHint,
  intervalHint,
  onModeChange,
  onMinutesChange,
  runNow,
  runNowKind,
  showIntervalSelect = true,
}: {
  id: string;
  label: string;
  mode: AutomationSyncMode;
  minutes: number | null;
  alwaysLiveHint: string;
  intervalHint: string;
  onModeChange: (mode: AutomationSyncMode) => void;
  onMinutesChange: (n: number) => void;
  runNow: ReturnType<typeof useRunNow>;
  runNowKind: RunNowKind;
  showIntervalSelect?: boolean;
}) {
  const isAlwaysLive = mode === "always_live";
  return (
    <div className="space-y-2 sm:col-span-2">
      <Label htmlFor={`${id}-sync-mode`}>{label}</Label>
      <div className="flex flex-wrap gap-2">
        <Select
          id={`${id}-sync-mode`}
          value={mode}
          onChange={(e) => onModeChange(e.target.value as AutomationSyncMode)}
        >
          {AUTOMATION_SYNC_MODES.map((m) => (
            <option key={m} value={m}>
              {m === "always_live" ? "Always live (on activity)" : "Interval"}
            </option>
          ))}
        </Select>
        {!isAlwaysLive && showIntervalSelect && minutes != null && (
          <Select
            id={`${id}-sync-interval`}
            value={String(minutes)}
            onChange={(e) => onMinutesChange(Number(e.target.value))}
            aria-label={`${label} interval`}
          >
            {AUTOMATION_SYNC_INTERVAL_MINUTES.map((m) => (
              <option key={m} value={m}>
                {formatClockIntervalLabel(m)}
              </option>
            ))}
          </Select>
        )}
        <RunNowButton runNow={runNow} kind={runNowKind} />
      </div>
      <p className="text-xs text-muted-foreground">{isAlwaysLive ? alwaysLiveHint : intervalHint}</p>
    </div>
  );
}
