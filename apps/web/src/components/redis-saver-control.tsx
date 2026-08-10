"use client";

import { useCallback, useEffect, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  parseWorkerApiJson,
  WORKER_MODE_LABELS,
  type WorkerMode,
  type WorkerState,
} from "@/lib/worker-control-shared";

/**
 * Dedicated on/off control for the “Redis Saver” feature
 * (Auto sleep-when-idle + wake-on-enqueue). ON → mode `auto`; OFF → `manual`.
 *
 * Built for Upstash's metered free tier plus per-second ECS Fargate billing.
 * Neither applies now that the worker and a self-hosted Redis share one
 * always-free VM, so the sleep half of this no longer happens: the worker
 * refuses to exit when nothing can wake it (apps/worker/src/idle-shutdown.ts).
 * The toggle still meaningfully selects `auto` vs `manual` — auto processes
 * jobs as they arrive, manual waits for Sync Now — so it is kept here in
 * Settings, but was removed from the dashboard where it was just noise.
 */
export function RedisSaverToggle({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  const [state, setState] = useState<WorkerState | null>(null);
  const [hidden, setHidden] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/worker", { cache: "no-store" });
      if (res.status === 401 || res.status === 403) {
        setHidden(true);
        return;
      }
      if (res.ok) setState((await res.json()) as WorkerState);
    } catch {
      // keep last known state
    }
  }, []);

  useEffect(() => {
    void fetchState();
    const interval = setInterval(() => void fetchState(), 15_000);
    return () => clearInterval(interval);
  }, [fetchState]);

  const enabled = state?.mode === "auto";

  function setSaver(nextEnabled: boolean) {
    const mode: WorkerMode = nextEnabled ? "auto" : "manual";
    startTransition(async () => {
      try {
        setFeedback(null);
        const res = await fetch("/api/admin/worker", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode }),
        });
        const data = (await parseWorkerApiJson(res)) as WorkerState & {
          error?: { message?: string };
        };
        if (res.ok) {
          setState(data);
          setFeedback({
            tone: "ok",
            text: nextEnabled
              ? "Redis Saver on — worker processes jobs as they arrive."
              : "Redis Saver off — use Sync Now when you want the worker to run.",
          });
          setTimeout(() => void fetchState(), 4_000);
          setTimeout(() => void fetchState(), 12_000);
        } else {
          setFeedback({
            tone: "err",
            text: data.error?.message ?? "Could not update Redis Saver.",
          });
        }
      } catch {
        setFeedback({
          tone: "err",
          text: "Could not update Redis Saver — network error.",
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
        const data = (await parseWorkerApiJson(res)) as {
          message?: string;
          error?: { message?: string };
        };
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
        setFeedback({ tone: "err", text: "Could not start sync — network error." });
      }
    });
  }

  if (hidden) return null;

  const statusLabel = !state
    ? "Loading…"
    : !state.configured
      ? "ECS not configured"
      : state.running
        ? `Running (${state.runningCount})`
        : "Sleeping";

  return (
    <div
      className={
        className ??
        (compact
          ? "flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
          : "space-y-4 rounded-xl border border-border bg-card p-4")
      }
      data-testid="redis-saver-control"
    >
      <div className="min-w-0 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-foreground">Redis Saver</span>
          <Badge variant={enabled ? "default" : "secondary"} data-testid="redis-saver-status">
            {enabled ? "On" : "Off"}
          </Badge>
          <Badge variant="outline">{statusLabel}</Badge>
          {state?.mode && state.mode !== "auto" && (
            <Badge variant="outline">{WORKER_MODE_LABELS[state.mode]}</Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {enabled
            ? "Worker processes jobs as they arrive. On the current always-on host it stays up rather than sleeping."
            : "Automatic wake is off. Turn on to process webhooks/jobs without Sync Now."}
        </p>
        {feedback ? (
          <p
            className={
              feedback.tone === "ok" ? "text-xs font-medium text-green-700" : "text-xs font-medium text-destructive"
            }
            role="status"
          >
            {feedback.text}
          </p>
        ) : null}
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant={enabled ? "outline" : "default"}
          disabled={isPending || !state}
          data-testid="redis-saver-toggle"
          onClick={() => setSaver(!enabled)}
        >
          {isPending ? "Updating…" : enabled ? "Turn off Redis Saver" : "Turn on Redis Saver"}
        </Button>
        {!enabled && (
          <Button size="sm" variant="outline" disabled={isPending || !state} onClick={() => void triggerSync()}>
            {isPending ? "Starting…" : "Sync Now"}
          </Button>
        )}
      </div>
    </div>
  );
}
