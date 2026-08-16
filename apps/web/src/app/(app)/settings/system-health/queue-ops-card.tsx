"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

interface QueueRow {
  name: string;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  paused: number;
  total: number;
}

interface QueuesPayload {
  queues: QueueRow[];
  worker_mode: string;
  wake_backend: "ecs" | "http" | "none";
  cron_secret_configured: boolean;
  worker_wake_url_configured: boolean;
  stranded_received: number;
  dlq_failed: number;
  checked_at: string;
  error?: { message?: string };
}

export function QueueOpsCard() {
  const [data, setData] = useState<QueuesPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/admin/queues", { cache: "no-store" });
      const json = (await res.json()) as QueuesPayload;
      if (!res.ok) {
        setError(json.error?.message ?? "Failed to load queue metrics.");
        return;
      }
      setData(json);
      setError(null);
    } catch {
      setError("Network error loading queues.");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(t);
  }, [refresh]);

  function reprocess(scope: "stranded" | "failed" | "both") {
    startTransition(async () => {
      setFeedback(null);
      try {
        const res = await fetch("/api/admin/webhooks/reprocess", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scope, limit: 100 }),
        });
        const json = (await res.json()) as { message?: string; error?: { message?: string } };
        if (!res.ok) {
          setFeedback(json.error?.message ?? "Reprocess failed.");
          return;
        }
        setFeedback(json.message ?? "Reprocess complete.");
        toast.success(json.message ?? "Reprocess complete.");
        void refresh();
      } catch {
        setFeedback("Network error during reprocess.");
      }
    });
  }

  const wakeLabel =
    data?.wake_backend === "ecs"
      ? "AWS ECS"
      : data?.wake_backend === "http"
        ? "HTTP wake URL"
        : "None configured";

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="text-lg">Queues &amp; load</CardTitle>
          <CardDescription>
            Live BullMQ depths, wake backend, cron secret, and stranded webhook catch-up. Polls every 15s.
          </CardDescription>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void refresh()} disabled={isPending}>
          Refresh
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            label="Wake backend"
            value={wakeLabel}
            ok={data?.wake_backend !== "none" && data != null}
          />
          <Stat
            label="CRON_SECRET"
            value={data?.cron_secret_configured ? "Configured" : "Missing"}
            ok={Boolean(data?.cron_secret_configured)}
          />
          <Stat
            label="Stranded (received)"
            value={String(data?.stranded_received ?? "—")}
            ok={(data?.stranded_received ?? 0) === 0}
          />
          <Stat
            label="DLQ (failed)"
            value={String(data?.dlq_failed ?? "—")}
            ok={(data?.dlq_failed ?? 0) === 0}
          />
        </div>

        {data?.queues?.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Queue</TableHead>
                <TableHead className="text-right">Waiting</TableHead>
                <TableHead className="text-right">Active</TableHead>
                <TableHead className="text-right">Delayed</TableHead>
                <TableHead className="text-right">Failed</TableHead>
                <TableHead className="text-right">Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.queues.map((q) => (
                <TableRow key={q.name}>
                  <TableCell className="font-medium">{q.name}</TableCell>
                  <TableCell className="text-right tabular-nums">{q.waiting}</TableCell>
                  <TableCell className="text-right tabular-nums">{q.active}</TableCell>
                  <TableCell className="text-right tabular-nums">{q.delayed}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {q.failed > 0 ? (
                      <Badge variant="destructive">{q.failed}</Badge>
                    ) : (
                      q.failed
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{q.total}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground">{data ? "No queue data." : "Loading queue depths…"}</p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={isPending || (data?.stranded_received ?? 0) === 0}
            onClick={() => reprocess("stranded")}
          >
            Reprocess stranded
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isPending || (data?.dlq_failed ?? 0) === 0}
            onClick={() => reprocess("failed")}
          >
            Retry DLQ failed
          </Button>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={isPending}
            onClick={() => reprocess("both")}
          >
            Reprocess both
          </Button>
        </div>

        {feedback ? <p className="text-sm text-muted-foreground">{feedback}</p> : null}
        {data?.checked_at ? (
          <p className="text-xs text-muted-foreground">
            Mode: {data.worker_mode} · Checked {new Date(data.checked_at).toLocaleString("en-PK")}
            {!data.cron_secret_configured
              ? " · Set CRON_SECRET on Vercel so daily worker-tick can wake Auto mode."
              : ""}
            {data.wake_backend === "none"
              ? " · Set ECS_* or WORKER_WAKE_URL so enqueue/cron can start the worker."
              : ""}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <div className="rounded-md border px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <div className="mt-1 flex items-center gap-2">
        <p className="text-sm font-semibold">{value}</p>
        <Badge variant={ok ? "secondary" : "destructive"} className={ok ? "bg-green-100 text-green-800" : undefined}>
          {ok ? "OK" : "Fix"}
        </Badge>
      </div>
    </div>
  );
}
