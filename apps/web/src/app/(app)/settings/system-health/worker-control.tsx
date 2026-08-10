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

import { RedisSaverToggle } from "@/components/redis-saver-control";
import {
  parseWorkerApiJson,
  WORKER_MODE_LABELS,
  type WorkerMode,
  type WorkerState,
} from "@/lib/worker-control-shared";

const MODE_LABELS = WORKER_MODE_LABELS;

// `off` keeps an entry (WorkerMode is a closed union and worker_settings can
// still hold it) but is not rendered as a choice — see the picker below.
const MODE_DESCRIPTIONS: Record<WorkerMode, string> = {
  auto: "Same as Redis Saver On — processes jobs as they arrive.",
  manual: "Same as Redis Saver Off — Sync Now only.",
  off: "Never wakes. Jobs stay queued until you change mode.",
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
    return parseWorkerApiJson(response);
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
          Turn Redis Saver on or off anytime. Advanced mode cards below match the same setting.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-2">
          <p className="text-sm font-medium">Redis Saver</p>
          <RedisSaverToggle />
        </div>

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
          <p className="text-sm font-medium">Advanced mode</p>
          {/* "off" is deliberately NOT offered here. It is still a valid
              WorkerMode (worker_settings can hold it, and the worker honours
              it on a host that can be woken again), but on the current
              always-on deployment selecting it would ask the worker to exit
              a process systemd immediately restarts -- a crash-restart loop
              recoverable only over SSH. The worker now refuses that exit
              when no wake backend exists (see apps/worker/src/idle-shutdown.ts);
              not rendering the button keeps the UI from inviting it. */}
          <div className="grid gap-2 sm:grid-cols-2">
            {(["auto", "manual"] as WorkerMode[]).map((m) => {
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
                  <p className="mt-1 text-xs leading-snug text-muted-foreground">{MODE_DESCRIPTIONS[m]}</p>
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
              feedback.tone === "ok" ? "text-sm text-green-700" : "text-sm text-destructive"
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
