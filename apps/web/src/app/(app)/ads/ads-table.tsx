"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ThunderLoader } from "@/components/ui/thunder-loader";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import { SpendRevenueChart } from "../dashboard-charts";
import { formatCurrency } from "../dashboard-data";
import {
  buildCampaignSpendRevenue,
  type AdInsightRow,
  type CampaignMetrics,
  type CampaignRow,
  type DeliveredShipmentRow,
  type OrderAttributionRow,
} from "./ads-data";

async function postJson(
  url: string,
  body?: unknown,
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (response.ok) return { ok: true, data: payload ?? undefined };
    const errorMessage = (payload?.error as { message?: string } | undefined)?.message;
    return { ok: false, error: errorMessage ?? `Request failed (${response.status}).` };
  } catch {
    return { ok: false, error: "Network error — please try again." };
  }
}

function formatPercent(value: number): string {
  return `${value.toFixed(2)}%`;
}

function formatRoas(value: number | null): string {
  return value === null ? "—" : value.toFixed(2);
}

export function AdsTable({
  campaigns,
  metrics,
  insights,
  orders,
  deliveredShipments,
  canWrite,
}: {
  campaigns: CampaignRow[];
  metrics: CampaignMetrics[];
  insights: AdInsightRow[];
  orders: OrderAttributionRow[];
  deliveredShipments: DeliveredShipmentRow[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [syncing, setSyncing] = React.useState(false);
  const [syncMessage, setSyncMessage] = React.useState<string | null>(null);
  const [statusTarget, setStatusTarget] = React.useState<CampaignRow | null>(null);
  const [budgetTarget, setBudgetTarget] = React.useState<CampaignRow | null>(null);
  const [drillDown, setDrillDown] = React.useState<CampaignRow | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const metricsById = new Map(metrics.map((m) => [m.campaignId, m]));

  async function handleSync() {
    setSyncing(true);
    setSyncMessage(null);
    const result = await postJson("/api/ads/sync");
    setSyncing(false);
    if (result.ok) {
      setSyncMessage((result.data?.message as string) ?? "Sync started.");
      router.refresh();
    } else {
      setSyncMessage(result.error ?? "Failed to start sync.");
    }
  }

  async function confirmStatusToggle() {
    if (!statusTarget) return;
    const nextStatus = statusTarget.status === "ACTIVE" ? "PAUSED" : "ACTIVE";
    setBusyId(statusTarget.id);
    setError(null);
    const result = await postJson(`/api/ads/campaigns/${statusTarget.id}/status`, { status: nextStatus });
    setBusyId(null);
    if (!result.ok) {
      const message = result.error ?? "Failed to update campaign status.";
      setError(message);
      toast.error(message);
      return;
    }
    toast.success(`Campaign ${nextStatus === "ACTIVE" ? "resumed" : "paused"}.`);
    setStatusTarget(null);
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        {canWrite && (
          <Button data-testid="ads-sync-button" variant="outline" size="sm" onClick={handleSync} disabled={syncing}>
            {syncing ? "Syncing…" : "Sync now"}
          </Button>
        )}
        {syncMessage && <p className="text-sm text-muted-foreground">{syncMessage}</p>}
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {campaigns.length === 0 ? (
        <p className="text-sm text-muted-foreground">No campaigns synced yet. Use "Sync now" to fetch from Meta.</p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Campaign</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Daily budget</TableHead>
                <TableHead className="text-right">Spend</TableHead>
                <TableHead className="text-right">CTR</TableHead>
                <TableHead className="text-right">CPM</TableHead>
                <TableHead className="text-right">Purchases</TableHead>
                <TableHead className="text-right">Messages</TableHead>
                <TableHead className="text-right">Meta ROAS</TableHead>
                <TableHead className="text-right">True ROAS</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {campaigns.map((campaign) => {
                const m = metricsById.get(campaign.id);
                const ctr = m && m.impressions > 0 ? (m.clicks / m.impressions) * 100 : 0;
                const cpm = m && m.impressions > 0 ? (m.spend / m.impressions) * 1000 : 0;
                return (
                  <TableRow key={campaign.id}>
                    <TableCell>
                      <button
                        type="button"
                        className="text-left font-medium underline-offset-2 hover:underline"
                        onClick={() => setDrillDown(campaign)}
                      >
                        {campaign.name ?? campaign.meta_campaign_id ?? campaign.id}
                      </button>
                      {campaign.objective && (
                        <p className="text-xs text-muted-foreground">{campaign.objective}</p>
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={campaign.status === "ACTIVE" ? "default" : "secondary"}>
                        {campaign.status ?? "—"}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {campaign.daily_budget != null ? formatCurrency(campaign.daily_budget) : "—"}
                    </TableCell>
                    <TableCell className="text-right">{formatCurrency(m?.spend ?? 0)}</TableCell>
                    <TableCell className="text-right">{formatPercent(ctr)}</TableCell>
                    <TableCell className="text-right">{formatCurrency(cpm)}</TableCell>
                    <TableCell className="text-right">{m?.purchases ?? 0}</TableCell>
                    <TableCell className="text-right">{m?.messagingConversations ?? 0}</TableCell>
                    <TableCell className="text-right">{formatRoas(m?.metaRoas ?? null)}</TableCell>
                    <TableCell className="text-right">{formatRoas(m?.trueRoas ?? null)}</TableCell>
                    <TableCell className="text-right">
                      {canWrite ? (
                        <div className="flex justify-end gap-2">
                          <Button
                            data-testid={`ads-status-toggle-${campaign.id}`}
                            variant="outline"
                            size="sm"
                            disabled={busyId === campaign.id}
                            onClick={() => setStatusTarget(campaign)}
                          >
                            {campaign.status === "ACTIVE" ? "Pause" : "Resume"}
                          </Button>
                          <Button data-testid={`ads-budget-${campaign.id}`} variant="outline" size="sm" onClick={() => setBudgetTarget(campaign)}>
                            Budget
                          </Button>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {statusTarget && (
        <Dialog open onOpenChange={(open) => !open && setStatusTarget(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                {statusTarget.status === "ACTIVE" ? "Pause" : "Resume"} campaign
              </DialogTitle>
              <DialogDescription>
                {statusTarget.status === "ACTIVE"
                  ? `Pause "${statusTarget.name}"? Meta will stop spending on this campaign immediately.`
                  : `Resume "${statusTarget.name}"? Meta will start spending on this campaign again.`}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setStatusTarget(null)} disabled={busyId === statusTarget.id}>
                Cancel
              </Button>
              <Button data-testid="ads-status-confirm-button" onClick={confirmStatusToggle} disabled={busyId === statusTarget.id}>
                {busyId === statusTarget.id ? <ThunderLoader className="mr-2 h-4 w-4" /> : null}
                {busyId === statusTarget.id ? "Saving…" : "Confirm"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {budgetTarget && (
        <BudgetDialog
          campaign={budgetTarget}
          onClose={() => setBudgetTarget(null)}
          onSaved={() => {
            setBudgetTarget(null);
            router.refresh();
          }}
        />
      )}

      {drillDown && (
        <Dialog open onOpenChange={(open) => !open && setDrillDown(null)}>
          <DialogContent className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{drillDown.name ?? drillDown.meta_campaign_id}</DialogTitle>
              <DialogDescription>Daily spend vs delivered revenue for the selected range.</DialogDescription>
            </DialogHeader>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Spend vs delivered revenue</CardTitle>
              </CardHeader>
              <CardContent>
                <SpendRevenueChart
                  data={buildCampaignSpendRevenue(drillDown.id, insights, orders, deliveredShipments, campaigns)}
                />
              </CardContent>
            </Card>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDrillDown(null)}>
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function BudgetDialog({
  campaign,
  onClose,
  onSaved,
}: {
  campaign: CampaignRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [value, setValue] = React.useState(campaign.daily_budget != null ? String(campaign.daily_budget) : "");
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    const dailyBudget = Number(value);
    if (!Number.isFinite(dailyBudget) || dailyBudget <= 0) {
      setError("Enter a positive daily budget.");
      return;
    }

    setSaving(true);
    const result = await postJson(`/api/ads/campaigns/${campaign.id}/budget`, { daily_budget: dailyBudget });
    setSaving(false);
    if (!result.ok) {
      const message = result.error ?? "Failed to update budget.";
      setError(message);
      toast.error(message);
      return;
    }
    toast.success("Daily budget updated.");
    onSaved();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Update daily budget</DialogTitle>
            <DialogDescription>
              Change the daily budget for "{campaign.name}". This pushes the change to Meta immediately.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="daily-budget">Daily budget (PKR)</Label>
            <Input
              id="daily-budget"
              type="number"
              min="1"
              step="1"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              required
            />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button data-testid="ads-budget-save-button" type="submit" disabled={saving}>
              {saving ? <ThunderLoader className="mr-2 h-4 w-4" /> : null}
              {saving ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
