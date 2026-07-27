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
  ok?: boolean;
  message?: string;
}

const MODE_LABELS: Record<WorkerMode, string> = {
  auto: "Auto (Always-on)",
  manual: "Manual (On-demand)",
  off: "Off",
};

const MODE_DESCRIPTIONS: Record<WorkerMode, string> = {
  auto: "Starts the ECS worker and keeps it running. Automations and syncs run in real time.",
  manual: "Stops the worker until you click Sync Now. After work finishes, it stops again (~2 min idle).",
  off: "Stops the ECS worker. Jobs stay queued in Redis until you choose Auto or Sync Now.",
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
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  async function fetchState() {
    try {
      const res = await fetch("/api/admin/worker", { cache: "no-store" });
      if (res.ok) setState(await res.json());
    } catch {
      // UI degrades gracefully
    }
  }

  async function safeJson(response: Response): Promise<unknown> {
    const text = await response.text();
    if (!text) return {};
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return { error: { message: "Server returned a non-JSON response. Please reload and try again." } };
    }
  }

  useEffect(() => {
    void fetchState();
    const interval = setInterval(() => void fetchState(), 15_000);
    return () => clearInterval(interval);
  }, []);

  async function setMode(mode: WorkerMode) {
    startTransition(async () => {
      try {
        setFeedback(null);
        const res = await fetch("/api/admin/worker", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode }),
        });
        const data = (await safeJson(res)) as WorkerState & { error?: { message?: string } };
        if (res.ok) {
          setState(data);
          const ecsNote =
            data.configured && data.desiredCount !== undefined
              ? ` ECS desired tasks: ${data.desiredCount}.`
              : "";
          setFeedback({
            tone: "ok",
            text: `Mode set to ${MODE_LABELS[mode]}.${ecsNote} Status updates in a few seconds.`,
          });
          setTimeout(() => void fetchState(), 4_000);
          setTimeout(() => void fetchState(), 12_000);
        } else {
          setFeedback({
            tone: "err",
            text: data.error?.message ?? "Could not update worker mode. Check Vercel AWS/ECS env vars.",
          });
        }
      } catch {
        setFeedback({
          tone: "err",
          text: "Could not update worker mode due to a network or server error.",
        });
      }
    });
  }

  async function triggerSync() {
    startTransition(async () => {
      try {
        setFeedback(null);
        const res = await fetch("/api/admin/worker", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sync" }),
        });
        const data = (await safeJson(res)) as { message?: string; error?: { message?: string } };
        if (res.ok) {
          setFeedback({ tone: "ok", text: data.message ?? "Sync started." });
          setTimeout(() => void fetchState(), 4_000);
          setTimeout(() => void fetchState(), 12_000);
        } else {
          setFeedback({
            tone: "err",
            text: data.error?.message ?? "Could not start sync.",
          });
        }
      } catch {
        setFeedback({
          tone: "err",
          text: "Could not start sync due to a network or server error.",
        });
      }
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Worker Control</CardTitle>
        <CardDescription>
          Tap a mode to save it and start or stop the ECS worker on AWS automatically.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm font-medium text-muted-foreground">Status:</span>
          {state ? <WorkerStatusBadge state={state} /> : <Badge variant="secondary">Loading…</Badge>}
          {state?.configured && (
            <span className="text-xs text-muted-foreground">
              ECS desired: {state.desiredCount} · running: {state.runningCount}
            </span>
          )}
        </div>

        <div className="space-y-3">
          <p className="text-sm font-medium">Mode</p>
          <div className="grid gap-2 sm:grid-cols-3">
            {(["auto", "manual", "off"] as WorkerMode[]).map((m) => {
              const active = state?.mode === m;
              return (
                <button
                  key={m}
                  type="button"
                  onClick={() => void setMode(m)}
                  disabled={isPending || !state}
                  className={[
                    "rounded-lg border p-3 text-left text-sm transition-colors",
                    active
                      ? "border-primary bg-primary/5 ring-1 ring-primary"
                      : "border-border hover:bg-muted/50",
                    isPending ? "opacity-60 cursor-wait" : "",
                  ].join(" ")}
                >
                  <p className="font-medium">{MODE_LABELS[m]}</p>
                  <p className="mt-1 text-xs text-muted-foreground leading-snug">{MODE_DESCRIPTIONS[m]}</p>
                </button>
              );
            })}
          </div>
        </div>

        {state && state.mode !== "auto" && (
          <div className="space-y-2">
            <Button variant="outline" disabled={isPending} onClick={() => void triggerSync()}>
              {isPending ? "Applying…" : "Sync Now"}
            </Button>
            <p className="text-xs text-muted-foreground">
              Starts one ECS task, processes queued jobs, then scales back down when idle.
            </p>
          </div>
        )}

        {feedback && (
          <p
            className={
              feedback.tone === "ok"
                ? "text-sm text-green-700"
                : "text-sm text-destructive"
            }
          >
            {feedback.text}
          </p>
        )}

        {state && !state.configured && (
          <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Add ECS_CLUSTER and ECS_SERVICE on Vercel (Production), redeploy, then try again.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
