"use client";

import * as React from "react";
import {
  AUTOMATION_CLOCK_INTERVAL_MINUTES,
  DEFAULT_AUTOMATION_CLOCK_SETTINGS,
  type AutomationClockSettings,
} from "@fabble/shared";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

type FormState = Omit<AutomationClockSettings, "id" | "updated_at" | "updated_by">;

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
          setForm({
            no_confirmation_scan_minutes: json.settings.no_confirmation_scan_minutes,
            abandoned_cart_scan_minutes: json.settings.abandoned_cart_scan_minutes,
            fulfillment_sweep_minutes: json.settings.fulfillment_sweep_minutes,
            stranded_webhook_sweep_minutes: json.settings.stranded_webhook_sweep_minutes,
            daily_summary_time: json.settings.daily_summary_time,
            daily_summary_timezone: json.settings.daily_summary_timezone,
            schedule_tick_enabled: json.settings.schedule_tick_enabled,
          });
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
      setOk("Saved. Worker will reload scanners shortly.");
      if (json.settings) {
        setForm({
          no_confirmation_scan_minutes: json.settings.no_confirmation_scan_minutes,
          abandoned_cart_scan_minutes: json.settings.abandoned_cart_scan_minutes,
          fulfillment_sweep_minutes: json.settings.fulfillment_sweep_minutes,
          stranded_webhook_sweep_minutes: json.settings.stranded_webhook_sweep_minutes,
          daily_summary_time: json.settings.daily_summary_time,
          daily_summary_timezone: json.settings.daily_summary_timezone,
          schedule_tick_enabled: json.settings.schedule_tick_enabled,
        });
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
              Apply `20260802060000_automation_schedule_control` so clock settings persist. Showing defaults until then.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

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
            onChange={(n) => setForm((p) => ({ ...p, no_confirmation_scan_minutes: n }))}
          />
          <IntervalField
            id="cart"
            label="Abandoned-cart scan"
            value={Number(form.abandoned_cart_scan_minutes)}
            onChange={(n) => setForm((p) => ({ ...p, abandoned_cart_scan_minutes: n }))}
          />
          <IntervalField
            id="fulfillment"
            label="Fulfillment sweep"
            value={Number(form.fulfillment_sweep_minutes)}
            onChange={(n) => setForm((p) => ({ ...p, fulfillment_sweep_minutes: n }))}
          />
          <IntervalField
            id="stranded"
            label="Stranded webhook sweep"
            value={Number(form.stranded_webhook_sweep_minutes)}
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
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (n: number) => void;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Select id={id} value={String(value)} onChange={(e) => onChange(Number(e.target.value))}>
        {AUTOMATION_CLOCK_INTERVAL_MINUTES.map((m) => (
          <option key={m} value={m}>
            Every {m} minutes
          </option>
        ))}
      </Select>
    </div>
  );
}
