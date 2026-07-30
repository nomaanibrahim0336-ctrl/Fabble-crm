"use client";

import { useCallback, useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface ActivityFeedItem {
  id: string;
  source: "generic" | "fulfillment";
  created_at: string;
  label: string;
  outcome: string;
  order_number: string | null;
  detail: Record<string, unknown> | null;
}

const POLL_INTERVAL_MS = 20_000;

const OUTCOME_VARIANT: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  success: "default",
  verified: "default",
  courier_booked: "default",
  dispatched: "default",
  out_for_delivery: "default",
  delivered: "default",
  completed: "default",
  failed: "destructive",
  courier_booking_failed: "destructive",
  failed_attempt: "destructive",
  not_interested: "destructive",
  skipped: "secondary",
  on_hold: "secondary",
  stage_frozen_by_toggle: "secondary",
};

function outcomeVariant(outcome: string): "default" | "secondary" | "destructive" | "outline" {
  return OUTCOME_VARIANT[outcome] ?? "outline";
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function AutomationActivityFeed() {
  const [items, setItems] = useState<ActivityFeedItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [migrationWarning, setMigrationWarning] = useState<boolean>(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/automation-activity", { cache: "no-store" });
      if (!res.ok) {
        setError("Could not load activity.");
        // Regression: the previous implementation only ever `return`ed here
        // without ever setting `items`, so the render fell into `!items -> Loading…`
        // while the error banner rendered above it — the "Could not load
        // activity. Loading…" state visible in the screenshot. Set items to
        // an empty array so the empty-state renders instead.
        setItems([]);
        return;
      }
      const data = (await res.json()) as { items: ActivityFeedItem[]; fulfillment_missing?: boolean };
      setItems(data.items);
      setMigrationWarning(data.fulfillment_missing === true);
      setError(null);
    } catch {
      setError("Could not load activity — network error.");
      setItems([]);
    }
  }, []);

  useEffect(() => {
    void load();
    const interval = setInterval(() => void load(), POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [load]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Recent activity</CardTitle>
        <CardDescription>
          Every automation run across the workspace — the generic rule builder and the Order Fulfillment Automation
          — newest first. Refreshes automatically every 20 seconds.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error ? <p className="mb-3 text-sm text-destructive">{error}</p> : null}
        {migrationWarning ? (
          <p className="mb-3 text-sm text-amber-600 dark:text-amber-400">
            Order Fulfillment Automation events are not yet visible — the database migration for that feature has
            not been applied to this workspace yet. Existing generic-automation rules are still shown below.
          </p>
        ) : null}
        {items === null ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No automation activity yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Source</TableHead>
                  <TableHead>Rule / stage</TableHead>
                  <TableHead>Outcome</TableHead>
                  <TableHead>Order</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{formatTime(item.created_at)}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{item.source === "fulfillment" ? "Fulfillment" : "Generic"}</Badge>
                    </TableCell>
                    <TableCell className="max-w-xs truncate text-sm">{item.label}</TableCell>
                    <TableCell>
                      <Badge variant={outcomeVariant(item.outcome)}>{item.outcome.replace(/_/g, " ")}</Badge>
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">{item.order_number ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
