"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { FULFILLMENT_STAGE_LABELS, type FulfillmentAutomationSettings, type FulfillmentStage } from "@fabble/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";

/** Stage toggle rows shown under the master switch — the 6 automated stages this workflow drives. */
const STAGE_TOGGLES: { stage: FulfillmentStage; column: keyof FulfillmentAutomationSettings; help: string }[] = [
  { stage: "verification", column: "stage_verification_enabled", help: "Asks the customer to confirm a new order via WhatsApp buttons." },
  { stage: "packing_authorization", column: "stage_packing_enabled", help: "Asks the customer to authorize packing before booking a courier." },
  { stage: "courier_booking", column: "stage_courier_booking_enabled", help: "Auto-books the default courier once packing is authorized." },
  { stage: "dispatch", column: "stage_dispatch_enabled", help: "Sends the pre-packing/dispatch notification with the tracking ID." },
  { stage: "delivery_tracking", column: "stage_delivery_tracking_enabled", help: "Sends out-for-delivery and delivered updates." },
  { stage: "failed_delivery_resolution", column: "stage_failed_delivery_enabled", help: "Asks the customer to confirm after a failed delivery attempt." },
];

const TEMPLATE_FIELDS: { key: keyof FulfillmentAutomationSettings; label: string }[] = [
  { key: "template_verification", label: "Verification ask (Yes/No buttons)" },
  { key: "template_verification_reconsideration", label: "Verification reconsideration (Confirm/Reject buttons)" },
  { key: "template_packing_auth", label: "Packing authorization ask" },
  { key: "template_packing_reconsideration", label: "Packing reconsideration" },
  { key: "template_dispatch", label: "Dispatch / pre-packing notification" },
  { key: "template_out_for_delivery", label: "Out for delivery" },
  { key: "template_delivered", label: "Delivered" },
  { key: "template_failed_delivery", label: "Failed-delivery ask" },
  { key: "template_failed_delivery_reconsideration", label: "Failed-delivery reconsideration" },
];

interface LoadResult {
  settings: FulfillmentAutomationSettings | null;
  migrationRequired: boolean;
  networkError: boolean;
}

async function fetchSettings(): Promise<LoadResult> {
  try {
    const res = await fetch("/api/settings/fulfillment-automation", { cache: "no-store" });
    if (!res.ok) return { settings: null, migrationRequired: false, networkError: true };
    const data = (await res.json()) as {
      settings: FulfillmentAutomationSettings | null;
      migration_required?: boolean;
    };
    return {
      settings: data.settings,
      migrationRequired: data.migration_required === true,
      networkError: false,
    };
  } catch {
    return { settings: null, migrationRequired: false, networkError: true };
  }
}

async function patchSettings(update: Partial<FulfillmentAutomationSettings>): Promise<{ settings?: FulfillmentAutomationSettings; error?: string }> {
  const res = await fetch("/api/settings/fulfillment-automation", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
  const data = (await res.json()) as { settings?: FulfillmentAutomationSettings; error?: { message?: string } };
  if (!res.ok) return { error: data.error?.message ?? "Could not save." };
  return { settings: data.settings };
}

/** Three-state discriminated load status so the render can distinguish "still loading" from "loaded but nothing to show". */
type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; settings: FulfillmentAutomationSettings }
  | { kind: "migration_required" }
  | { kind: "network_error" };

export function FulfillmentAutomationForm() {
  const [loadState, setLoadState] = useState<LoadState>({ kind: "loading" });
  const [form, setForm] = useState<Partial<FulfillmentAutomationSettings>>({});
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  const load = useCallback(async () => {
    const result = await fetchSettings();
    // Regression pin: this used to be `if (data) setSettings(data)`, so a null
    // response left `settings` at its initial null and the render stuck on
    // "Loading…" forever — exactly the state visible in the screenshot when
    // the migration is not applied.
    if (result.networkError) {
      setLoadState({ kind: "network_error" });
      return;
    }
    if (result.migrationRequired || !result.settings) {
      setLoadState({ kind: "migration_required" });
      return;
    }
    setLoadState({ kind: "ready", settings: result.settings });
    setForm(result.settings);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const settings = loadState.kind === "ready" ? loadState.settings : null;

  function toggle(column: keyof FulfillmentAutomationSettings, next: boolean) {
    startTransition(async () => {
      setFeedback(null);
      const result = await patchSettings({ [column]: next } as Partial<FulfillmentAutomationSettings>);
      if (result.settings) {
        setLoadState({ kind: "ready", settings: result.settings });
        setForm(result.settings);
      } else {
        setFeedback({ tone: "err", text: result.error ?? "Could not update." });
      }
    });
  }

  function saveConfig() {
    startTransition(async () => {
      setFeedback(null);
      const result = await patchSettings({
        default_courier: form.default_courier,
        default_weight_grams: form.default_weight_grams,
        default_pieces: form.default_pieces,
        ...Object.fromEntries(TEMPLATE_FIELDS.map(({ key }) => [key, form[key] ?? null])),
      });
      if (result.settings) {
        setLoadState({ kind: "ready", settings: result.settings });
        setForm(result.settings);
        setFeedback({ tone: "ok", text: "Saved." });
      } else {
        setFeedback({ tone: "err", text: result.error ?? "Could not save." });
      }
    });
  }

  if (loadState.kind === "loading") {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }

  if (loadState.kind === "network_error") {
    return (
      <div className="rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
        <p className="font-medium text-destructive">Could not load configuration.</p>
        <p className="mt-1 text-muted-foreground">Refresh the page or check your network connection and try again.</p>
      </div>
    );
  }

  if (loadState.kind === "migration_required") {
    return (
      <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4 text-sm">
        <p className="font-medium text-amber-700 dark:text-amber-400">Database migration required</p>
        <p className="mt-1 text-muted-foreground">
          The <code className="rounded bg-muted px-1 py-0.5">fulfillment_automation_settings</code> table has not
          been created in this workspace yet. Apply the migration{" "}
          <code className="rounded bg-muted px-1 py-0.5">20260730100000_fulfillment_automation.sql</code> to your
          Supabase project (via <code>supabase db push</code> or the SQL editor), then refresh this page. Until then,
          new orders continue to flow through the existing manual process untouched.
        </p>
      </div>
    );
  }

  if (!settings) return null;

  const masterOn = settings.enabled;

  return (
    <div className="space-y-6">
      <Card data-testid="fulfillment-automation-master">
        <CardHeader className="flex flex-row items-center justify-between gap-4 space-y-0">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <CardTitle className="text-base">Order Fulfillment Automation</CardTitle>
              <Badge variant={masterOn ? "default" : "secondary"} data-testid="fulfillment-automation-status">
                {masterOn ? "On" : "Off"}
              </Badge>
            </div>
            <CardDescription>
              {masterOn
                ? "Running. New orders enter Verification automatically; in-flight orders keep advancing."
                : "Off — a true kill switch. New orders are untouched, and any order already mid-flow is frozen in place until you turn this back on."}
            </CardDescription>
          </div>
          <Button
            variant={masterOn ? "outline" : "default"}
            disabled={isPending}
            data-testid="fulfillment-automation-master-toggle"
            onClick={() => toggle("enabled", !masterOn)}
          >
            {isPending ? "Updating…" : masterOn ? "Turn off" : "Turn on"}
          </Button>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Stages</CardTitle>
          <CardDescription>
            Turn any stage off independently. An order already waiting on a disabled stage freezes in place — no
            auto-skip, no auto-confirm — until you re-enable it or handle it manually.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {STAGE_TOGGLES.map(({ stage, column, help }) => {
            const on = Boolean(settings[column]);
            return (
              <div
                key={stage}
                className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
                data-testid={`fulfillment-stage-${stage}`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-foreground">{FULFILLMENT_STAGE_LABELS[stage]}</span>
                    <Badge variant={on ? "default" : "secondary"}>{on ? "On" : "Off"}</Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">{help}</p>
                </div>
                <Button
                  size="sm"
                  variant={on ? "outline" : "default"}
                  disabled={isPending}
                  onClick={() => toggle(column, !on)}
                >
                  {on ? "Turn off" : "Turn on"}
                </Button>
              </div>
            );
          })}

          <div
            className="flex flex-col gap-3 rounded-xl border border-dashed border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
            data-testid="fulfillment-stage-reminders"
          >
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium text-foreground">Reminders &amp; reconsideration</span>
                <Badge variant={settings.reminders_enabled ? "default" : "secondary"}>
                  {settings.reminders_enabled ? "On" : "Off"}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Cross-cutting: the 24h/48h no-reply reminders and the 24h-after-"NO" reconsideration message, across
                every stage above.
              </p>
            </div>
            <Button
              size="sm"
              variant={settings.reminders_enabled ? "outline" : "default"}
              disabled={isPending}
              onClick={() => toggle("reminders_enabled", !settings.reminders_enabled)}
            >
              {settings.reminders_enabled ? "Turn off" : "Turn on"}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Courier auto-booking defaults</CardTitle>
          <CardDescription>Used only by the Courier Booking stage — there's no human in the loop to enter a real parcel weight.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="default_courier">Default courier</Label>
            <Select
              id="default_courier"
              value={form.default_courier ?? "leopards"}
              onChange={(e) => setForm((f) => ({ ...f, default_courier: e.target.value }))}
            >
              <option value="leopards">Leopards</option>
              <option value="postex">PostEx</option>
              <option value="tcs">TCS</option>
              <option value="trax">Trax</option>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="default_weight_grams">Default weight (grams)</Label>
            <Input
              id="default_weight_grams"
              type="number"
              min={1}
              value={form.default_weight_grams ?? 500}
              onChange={(e) => setForm((f) => ({ ...f, default_weight_grams: Number(e.target.value) }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="default_pieces">Default pieces</Label>
            <Input
              id="default_pieces"
              type="number"
              min={1}
              value={form.default_pieces ?? 1}
              onChange={(e) => setForm((f) => ({ ...f, default_pieces: Number(e.target.value) }))}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">WhatsApp templates</CardTitle>
          <CardDescription>
            Enter the exact name of each approved template (Settings → Message templates). Create these in Meta
            Business Manager first, with Yes/No or Confirm/Reject quick-reply buttons using the payload values{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">FULFILLMENT_YES</code>,{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">FULFILLMENT_NO</code>,{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">FULFILLMENT_CONFIRM</code>,{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">FULFILLMENT_REJECT</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          {TEMPLATE_FIELDS.map(({ key, label }) => (
            <div key={key} className="space-y-1.5">
              <Label htmlFor={key}>{label}</Label>
              <Input
                id={key}
                value={(form[key] as string | null | undefined) ?? ""}
                placeholder="template_name"
                onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value || null }))}
              />
            </div>
          ))}
        </CardContent>
      </Card>

      <div className="flex items-center gap-3">
        <Button disabled={isPending} onClick={saveConfig} data-testid="fulfillment-automation-save">
          {isPending ? "Saving…" : "Save configuration"}
        </Button>
        {feedback ? (
          <p className={feedback.tone === "ok" ? "text-sm font-medium text-green-700" : "text-sm font-medium text-destructive"} role="status">
            {feedback.text}
          </p>
        ) : null}
      </div>
    </div>
  );
}
