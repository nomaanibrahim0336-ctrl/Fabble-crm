"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

interface AnalyticsRow {
  bucket: string;
  source: string;
  rule_id: string | null;
  rule_name: string | null;
  status: string;
  count: number;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgo(n: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

export function AutomationAnalyticsClient() {
  const [granularity, setGranularity] = React.useState<"day" | "hour" | "action">("day");
  const [from, setFrom] = React.useState(daysAgo(7));
  const [to, setTo] = React.useState(today());
  const [includeFulfillment, setIncludeFulfillment] = React.useState(false);
  const [rows, setRows] = React.useState<AnalyticsRow[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  const query = React.useMemo(() => {
    const params = new URLSearchParams({
      granularity,
      from,
      to,
    });
    if (includeFulfillment) params.set("include", "fulfillment");
    return params.toString();
  }, [granularity, from, to, includeFulfillment]);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/automations/analytics?${query}`);
      const json = await res.json();
      if (!res.ok) {
        setError(json?.error?.message ?? "Failed to load analytics.");
        setRows([]);
        return;
      }
      setRows(json.rows ?? []);
    } catch {
      setError("Network error.");
    } finally {
      setLoading(false);
    }
  }

  React.useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Filters</CardTitle>
          <CardDescription>
            External APIs: <code className="text-xs">/api/automations/analytics</code> and{" "}
            <code className="text-xs">/api/automations/export</code>. See{" "}
            <code className="text-xs">docs/AutomationRulesMasterGuide.md</code>.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-2">
            <Label htmlFor="grain">Granularity</Label>
            <Select
              id="grain"
              value={granularity}
              onChange={(e) => setGranularity(e.target.value as "day" | "hour" | "action")}
            >
              <option value="day">Daily</option>
              <option value="hour">Hourly</option>
              <option value="action">Per action / status</option>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="from">From</Label>
            <Input id="from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="to">To</Label>
            <Input id="to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <label className="flex items-end gap-2 pb-2 text-sm">
            <input
              type="checkbox"
              checked={includeFulfillment}
              onChange={(e) => setIncludeFulfillment(e.target.checked)}
            />
            Include fulfillment events
          </label>
          <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-4">
            <Button type="button" onClick={() => void load()} disabled={loading}>
              {loading ? "Loading…" : "Refresh"}
            </Button>
            <a
              className="inline-flex h-10 items-center justify-center rounded-md border border-input bg-background px-4 text-sm font-medium hover:bg-accent"
              href={`/api/automations/export?format=csv&${query}`}
            >
              Export CSV
            </a>
            <a
              className="inline-flex h-10 items-center justify-center rounded-md border border-input bg-background px-4 text-sm font-medium hover:bg-accent"
              href={`/api/automations/export?format=xlsx&${query}`}
            >
              Export XLSX
            </a>
          </div>
        </CardContent>
      </Card>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Results</CardTitle>
          <CardDescription>{rows.length} bucket{rows.length === 1 ? "" : "s"}</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Bucket</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Rule</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Count</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-muted-foreground">
                    No rows in this range.
                  </TableCell>
                </TableRow>
              )}
              {rows.map((row, i) => (
                <TableRow key={`${row.bucket}-${row.status}-${row.rule_id}-${i}`}>
                  <TableCell className="whitespace-nowrap font-mono text-xs">{row.bucket}</TableCell>
                  <TableCell>{row.source}</TableCell>
                  <TableCell>{row.rule_name ?? "—"}</TableCell>
                  <TableCell>{row.status}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.count}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
