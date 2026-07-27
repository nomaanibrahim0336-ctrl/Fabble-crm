"use client";

import { useState, useEffect, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

type WorkerMode = "auto" | "manual" | "off";

interface WorkerState {
  mode: WorkerMode;
  configured: boolean;
  running: boolean;
  runningCount: number;
  desiredCount: number;
}

const MODE_LABELS: Record<WorkerMode, string> = {
  auto: "Auto (Always-on)",
  manual: "Manual (On-demand)",
  off: "Off",
};

const MODE_DESCRIPTIONS: Record<WorkerMode, string> = {
  auto: "Worker runs 24/7 — all automations, syncs, and message sends fire in real time. Higher ECS cost.",
  manual: 'Worker is off by default. Click "Sync Now" to start a one-time run; it stops automatically when queues are empty.',
  off: "Worker is completely stopped. Queued jobs wait in Redis until you switch to Auto or run a Sync.",
};

function WorkerStatusBadge({ state }: { state: WorkerState }) {
  if (!state.configured) {
    return <Badge variant="secondary">ECS not configured</Badge>;
  }
  if (state.running) {
    const label = `Running (${state.runningCount} task${state.runningCount !== 1 ? "s" : ""})`;
    return <Badge className="bg-green-100 text-green-800 hover:bg-green-100">{label}</Badge>;
  }
  return <Badge variant="secondary">Stopped</Badge>;
}

export function WorkerControlCard() {
  const [state, setState] = useState<WorkerState | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  async function fetchState() {
    try {
      const res = await fetch("/api/admin/worker");
      if (res.ok) setState(await res.json());
    } catch {
      // silently ignore — UI degrades gracefully
    }
  }

  useEffect(() => {
    void fetchState();
    // Refresh every 30 s to pick up ECS state changes.
    const interval = setInterval(() => void fetchState(), 30_000);
    return () => clearInterval(interval);
  }, []);

  async function setMode(mode: WorkerMode) {
    startTransition(async () => {
      setSyncMessage(null);
      const res = await fetch("/api/admin/worker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      if (res.ok) setState(await res.json());
    });
  }

  async function triggerSync() {
    startTransition(async () => {
      setSyncMessage(null);
      const res = await fetch("/api/admin/worker", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync" }),
      });
      if (res.ok) {
        const data = await res.json();
        setSyncMessage(data.message ?? "Sync started.");
        // Refresh status after a few seconds so the new running count shows.
        setTimeout(() => void fetchState(), 5_000);
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Worker Control</CardTitle>
        <CardDescription>
          Control when the background worker runs — processes Shopify syncs, WhatsApp
          automations, message sends, and reminders.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Current status */}
        <div className="flex items-center gap-3">
          <span className="text-sm font-medium text-muted-foreground">Status:</span>
          {state ? <WorkerStatusBadge state={state} /> : <Badge variant="secondary">Loading…</Badge>}
        </div>

        {/* Mode selector */}
        <div className="space-y-3">
          <p className="text-sm font-medium">Mode</p>
          <div className="grid gap-2 sm:grid-cols-3">
            {(["auto", "manual", "off"] as WorkerMode[]).map((m) => {
              const active = state?.mode === m;
              return (
                <button
                  key={m}
                  onClick={() => void setMode(m)}
                  disabled={isPending || !state || active}
                  className={[
                    "rounded-lg border p-3 text-left text-sm transition-colors",
                    active
                      ? "border-primary bg-primary/5 ring-1 ring-primary"
                      : "border-border hover:bg-muted/50",
                    isPending ? "opacity-50 cursor-not-allowed" : "",
                  ].join(" ")}
                >
                  <p className="font-medium">{MODE_LABELS[m]}</p>
                  <p className="mt-1 text-xs text-muted-foreground leading-snug">{MODE_DESCRIPTIONS[m]}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Sync Now button (only relevant in manual / off) */}
        {state && state.mode !== "auto" && (
          <div className="space-y-2">
            <Button
              variant="outline"
              disabled={isPending}
              onClick={() => void triggerSync()}
            >
              {isPending ? "Starting…" : "Sync Now"}
            </Button>
            <p className="text-xs text-muted-foreground">
              Starts the worker for one run. It will stop automatically once all queues are empty (≈2 min idle).
            </p>
            {syncMessage && (
              <p className="text-sm text-green-700">{syncMessage}</p>
            )}
          </div>
        )}

        {/* ECS not configured notice */}
        {state && !state.configured && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            ECS scaling is not configured (ECS_CLUSTER / ECS_SERVICE env vars missing).
            Mode changes are saved but will not start or stop the worker automatically.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
