"use client";

import * as React from "react";
import {
  AUTOMATION_CLOCK_INTERVAL_MINUTES,
  AUTOMATION_SYNC_INTERVAL_MINUTES,
  DEFAULT_AUTOMATION_CLOCK_SETTINGS,
  formatClockIntervalLabel,
  type AutomationClockSettings,
} from "@fabble/shared";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

type FormState = Omit<AutomationClockSettings, "id" | "updated_at" | "updated_by">;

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
    courier_poll_minutes: merged.courier_poll_minutes,
    meta_insights_minutes: merged.meta_insights_minutes,
    shopify_reconcile_time: merged.shopify_reconcile_time,
    shopify_reconcile_timezone: merged.shopify_reconcile_timezone,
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
          <CardTitle className="text-lg">Data sync intervals</CardTitle>
          <CardDescription>
            Courier, Inbox, Meta Ads, and Shopify pull cadences. Allowed: 15m, 30m, 1h, 3h, 6h, 12h,
            or daily. Saving reloads the worker without redeploy.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <IntervalField
            id="courier-poll"
            label="Courier tracking poll"
            hint="PostEx / Leopards status fallback"
            value={Number(form.courier_poll_minutes)}
            options={AUTOMATION_SYNC_INTERVAL_MINUTES}
            onChange={(n) => setForm((p) => ({ ...p, courier_poll_minutes: n }))}
          />
          <IntervalField
            id="inbox-sync"
            label="Inbox catch-up"
            hint="Stranded WhatsApp / ManyChat webhooks"
            value={Number(form.inbox_sync_minutes)}
            options={AUTOMATION_SYNC_INTERVAL_MINUTES}
            onChange={(n) => setForm((p) => ({ ...p, inbox_sync_minutes: n }))}
          />
          <IntervalField
            id="meta-insights"
            label="Meta Ads insights"
            hint="Campaign + insights pull for connected ad accounts"
            value={Number(form.meta_insights_minutes)}
            options={AUTOMATION_SYNC_INTERVAL_MINUTES}
            onChange={(n) => setForm((p) => ({ ...p, meta_insights_minutes: n }))}
          />
          <div className="space-y-2">
            <Label htmlFor="shopify-time">Shopify reconcile time</Label>
            <Input
              id="shopify-time"
              type="time"
              value={form.shopify_reconcile_time}
              onChange={(e) => setForm((p) => ({ ...p, shopify_reconcile_time: e.target.value }))}
            />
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
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Scanner intervals</CardTitle>
          <CardDescription>Allowed values: 5, 10, 15, 30, or 60 minutes.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <IntervalField
            id="no-confirm"
            label="No-confirmation scan"
            value={Number(form.no_confirmation_scan_minutes)}
            options={AUTOMATION_CLOCK_INTERVAL_MINUTES}
            onChange={(n) => setForm((p) => ({ ...p, no_confirmation_scan_minutes: n }))}
          />
          <IntervalField
            id="cart"
            label="Abandoned-cart scan"
            value={Number(form.abandoned_cart_scan_minutes)}
            options={AUTOMATION_CLOCK_INTERVAL_MINUTES}
            onChange={(n) => setForm((p) => ({ ...p, abandoned_cart_scan_minutes: n }))}
          />
          <IntervalField
            id="fulfillment"
            label="Fulfillment sweep"
            value={Number(form.fulfillment_sweep_minutes)}
            options={AUTOMATION_CLOCK_INTERVAL_MINUTES}
            onChange={(n) => setForm((p) => ({ ...p, fulfillment_sweep_minutes: n }))}
          />
          <IntervalField
            id="stranded"
            label="Stranded webhook sweep"
            value={Number(form.stranded_webhook_sweep_minutes)}
            options={AUTOMATION_CLOCK_INTERVAL_MINUTES}
            onChange={(n) => setForm((p) => ({ ...p, stranded_webhook_sweep_minutes: n }))}
          />
          <div className="space-y-2">
            <Label htmlFor="summary-time">Daily summary time</Label>
            <Input
              id="summary-time"
              type="time"
              value={form.daily_summary_time}
              onChange={(e) => setForm((p) => ({ ...p, daily_summary_time: e.target.value }))}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="summary-tz">Daily summary timezone</Label>
            <Input
              id="summary-tz"
              value={form.daily_summary_timezone}
              onChange={(e) => setForm((p) => ({ ...p, daily_summary_timezone: e.target.value }))}
            />
          </div>
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input
              type="checkbox"
              checked={form.schedule_tick_enabled}
              onChange={(e) => setForm((p) => ({ ...p, schedule_tick_enabled: e.target.checked }))}
            />
            Enable hourly/daily schedule tick (every minute)
          </label>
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
    </form>
  );
}

function IntervalField({
  id,
  label,
  hint,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  value: number;
  options: readonly number[];
  onChange: (n: number) => void;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select id={id} value={String(value)} onChange={(e) => onChange(Number(e.target.value))}>
        {options.map((m) => (
          <option key={m} value={m}>
            {formatClockIntervalLabel(m)}
          </option>
        ))}
      </Select>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
