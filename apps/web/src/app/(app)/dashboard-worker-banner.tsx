"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  parseWorkerApiJson,
  WORKER_MODE_LABELS,
  type WorkerMode,
  type WorkerState,
} from "@/lib/worker-control-shared";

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

/**
 * Compact worker notice on the main dashboard when mode is Manual or Off —
 * same Sync Now action as Settings → System Health.
 */
export function DashboardWorkerBanner() {
  const [state, setState] = useState<WorkerState | null>(null);
  const [hidden, setHidden] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  async function fetchState() {
    try {
      const res = await fetch("/api/admin/worker", { cache: "no-store" });
      if (res.status === 401 || res.status === 403) {
        setHidden(true);
        return;
      }
      if (res.ok) setState(await res.json());
    } catch {
      // omit banner on network errors
    }
  }

  useEffect(() => {
    void fetchState();
    const interval = setInterval(() => void fetchState(), 15_000);
    return () => clearInterval(interval);
  }, []);

  async function triggerSync() {
    startTransition(async () => {
      try {
        setFeedback(null);
        const res = await fetch("/api/admin/worker", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sync" }),
        });
        const data = (await parseWorkerApiJson(res)) as { message?: string; error?: { message?: string } };
        if (res.ok) {
          setFeedback(data.message ?? "Sync started.");
          setTimeout(() => void fetchState(), 4_000);
          setTimeout(() => void fetchState(), 12_000);
        } else {
          setFeedback(data.error?.message ?? "Could not start sync.");
        }
      } catch {
        setFeedback("Could not start sync — network error.");
      }
    });
  }

  if (hidden || !state) return null;
  const mode = state.mode as WorkerMode;
  if (mode === "auto") return null;

  return (
    <div
      className="dash-item flex flex-col gap-3 rounded-xl border border-amber-200/80 bg-amber-50/90 px-4 py-3 dark:border-amber-900/50 dark:bg-amber-950/40 sm:flex-row sm:items-center sm:justify-between"
      style={{ animationDelay: "80ms" }}
      role="status"
    >
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-amber-950 dark:text-amber-100">Background worker</span>
          <Badge
            variant="outline"
            className="border-amber-300 bg-white/80 text-amber-900 dark:border-amber-800 dark:bg-transparent dark:text-amber-100"
          >
            {WORKER_MODE_LABELS[mode]}
          </Badge>
          <WorkerStatusBadge state={state} />
        </div>
        <p className="text-xs text-amber-900/90 dark:text-amber-200/90">
          {mode === "manual"
            ? "Jobs run only after Sync Now. The worker stops again when the queue is idle (~2 min)."
            : "Worker is off. Queued jobs wait in Redis until you sync or switch to Auto in System Health."}
        </p>
        {feedback ? <p className="text-xs font-medium text-amber-950 dark:text-amber-100">{feedback}</p> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button size="sm" disabled={isPending} onClick={() => void triggerSync()}>
          {isPending ? "Starting…" : "Sync Now"}
        </Button>
        <Button asChild size="sm" variant="outline" className="border-amber-300 dark:border-amber-800">
          <Link href="/settings/system-health">Worker settings</Link>
        </Button>
      </div>
    </div>
  );
}
