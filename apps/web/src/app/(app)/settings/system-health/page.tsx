import { can, type Provider } from "@fabble/shared";

import { PageHeader } from "@/components/layout/page-header";
import { Badge } from "@/components/ui/badge";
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
import { getCurrentProfile } from "@/lib/auth";
import { checkRedisHealth, checkS3Health, checkSupabaseHealth, type HealthCheckResult } from "@/lib/infra-health";
import { listIntegrations } from "@/lib/integrations";
import { createClient } from "@/lib/supabase/server";
import { checkCourierWorker } from "@/lib/worker-health";
import { QueueOpsCard } from "./queue-ops-card";
import { WorkerControlCard } from "./worker-control";

export const metadata = { title: "System Health" };
export const dynamic = "force-dynamic";

const COURIER_PROVIDERS: readonly Provider[] = ["leopards", "postex", "tcs", "trax"];

interface FailedWebhookRow {
  id: string;
  provider: string;
  topic: string | null;
  error: string | null;
  created_at: string;
}

/**
 * A webhook this app answered 401/403 on because its signature or shared
 * secret did not verify — `status = 'skipped'`, distinct from the `'failed'`
 * dead-letter rows below (those authenticated fine and then blew up during
 * processing).
 *
 * These were invisible until now, and that gap hid a real outage: PostEx sent
 * genuine status pushes for live shipments for over two weeks, every one was
 * rejected on a missing `X-PostEx-Secret`, and nothing anywhere said so —
 * `webhook_events` was the only record, and no page read this status. A
 * rejected webhook is normally just internet noise (scanners, or this repo's
 * own API contract tests, which forge signatures on purpose), so this panel
 * deliberately does not alarm; it exists so a *sustained* run of rejections
 * from one provider is something you can actually see.
 */
interface RejectedWebhookGroup {
  provider: string;
  n: number;
  newest: string;
  error: string | null;
}

interface CourierBookingLogRow {
  id: string;
  action: string;
  after: {
    courier?: string;
    order_number?: string;
    cn_number?: string;
    error?: string;
  } | null;
  created_at: string;
}

/**
 * Settings → System Health (spec 11, Phase 4): integration connectivity at a
 * glance plus the webhook dead-letter list (`webhook_events.status = 'failed'`).
 *
 * Owner-only, mirroring the RLS on `integrations` (owner-only select) — the
 * same gate as Settings → Integrations.
 */
export default async function SystemHealthPage() {
  const auth = await getCurrentProfile();
  if (!auth) return null;

  if (!can(auth.profile.role, "integrations.manage")) {
    return (
      <div className="space-y-6">
        <PageHeader title="System Health" />
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">No access</CardTitle>
            <CardDescription>
              Only the workspace owner can view system health.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const supabase = createClient();
  const integrations = await listIntegrations(supabase);

  const [supabaseHealth, redisHealth, s3Health, courierWorker] = await Promise.all([
    checkSupabaseHealth(),
    checkRedisHealth(),
    checkS3Health(),
    checkCourierWorker(),
  ]);

  const { data: failedWebhooks, error: failedError } = await supabase
    .from("webhook_events")
    .select("id, provider, topic, error, created_at")
    .eq("status", "failed")
    .order("created_at", { ascending: false })
    .limit(50)
    .returns<FailedWebhookRow[]>();
  if (failedError) throw new Error(failedError.message);

  // Rejected (signature/secret) webhooks, rolled up per provider rather than
  // listed row-by-row: the useful signal here is "provider X has been getting
  // turned away N times, most recently at T", not each individual attempt.
  const { data: rejectedRows } = await supabase
    .from("webhook_events")
    .select("provider, error, created_at")
    .eq("status", "skipped")
    .order("created_at", { ascending: false })
    .limit(200)
    .returns<{ provider: string; error: string | null; created_at: string }[]>();

  // A Map, not a plain object keyed by `row.provider`: the provider string
  // comes from a DB row, and indexing an object literal with it is exactly the
  // prototype-pollution shape `security/detect-object-injection` flags.
  const rejectedByProvider = new Map<string, RejectedWebhookGroup>();
  for (const row of rejectedRows ?? []) {
    const existing = rejectedByProvider.get(row.provider);
    if (existing) {
      existing.n += 1;
      // Rows arrive newest-first, so the error already stored is the most
      // recent one — don't overwrite it with older text.
      continue;
    }
    rejectedByProvider.set(row.provider, {
      provider: row.provider,
      n: 1,
      newest: row.created_at,
      error: row.error,
    });
  }
  const rejectedWebhooks = [...rejectedByProvider.values()].sort((a, b) => b.n - a.n);

  const { data: courierBookingLog } = await supabase
    .from("audit_log")
    .select("id, action, after, created_at")
    .in("action", ["courier.booked", "courier.book_failed"])
    .order("created_at", { ascending: false })
    .limit(50)
    .returns<CourierBookingLogRow[]>();

  const couriers = integrations.filter((i) => COURIER_PROVIDERS.includes(i.provider));

  return (
    <div className="space-y-6">
      <PageHeader
        title="System Health"
        description="Worker wake, BullMQ depths, infrastructure, integrations, and webhook dead-letter recovery."
      />

      <WorkerControlCard />

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Oracle worker connection</CardTitle>
          <CardDescription>
            Checks the shared Redis connection and the courier sync queue. Refresh this page to check again.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span>Redis connection:</span> <HealthBadge result={redisHealth} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span>Courier queue worker:</span>
            <Badge variant={courierWorker === "connected" ? "secondary" : "outline"}>
              {courierWorker === "connected" ? "Connected" : courierWorker === "not_detected" ? "Not detected" : "Unable to verify"}
            </Badge>
          </div>
          <p className="text-muted-foreground">
            A queue connection does not verify the worker’s hosting provider, software version, or successful courier syncs. Check the Oracle VM and job logs for those details.
          </p>
        </CardContent>
      </Card>

      <QueueOpsCard />

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Infrastructure connectivity</CardTitle>
          <CardDescription>
            Live reachability of the services this deployment depends on — Supabase (database + auth), Redis
            (queues + rate limiting) and, when configured, AWS S3 (object storage).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Service</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Detail</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <TableRow>
                <TableCell className="font-medium">Supabase</TableCell>
                <TableCell>
                  <HealthBadge result={supabaseHealth} />
                </TableCell>
                <TableCell className="max-w-md truncate text-muted-foreground">
                  {supabaseHealth.error ?? "Reachable"}
                </TableCell>
              </TableRow>
              <TableRow>
                <TableCell className="font-medium">Redis</TableCell>
                <TableCell>
                  <HealthBadge result={redisHealth} />
                </TableCell>
                <TableCell className="max-w-md truncate text-muted-foreground">
                  {redisHealth.error ?? "Reachable"}
                </TableCell>
              </TableRow>
              <TableRow>
                <TableCell className="font-medium">AWS S3</TableCell>
                <TableCell>
                  {s3Health === null ? (
                    <Badge variant="secondary">Not configured</Badge>
                  ) : (
                    <HealthBadge result={s3Health} />
                  )}
                </TableCell>
                <TableCell className="max-w-md truncate text-muted-foreground">
                  {s3Health === null
                    ? "Optional — branding uploads use Supabase Storage until AWS_S3_BUCKET/AWS_REGION are set."
                    : s3Health.error ?? "Reachable"}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Integrations</CardTitle>
          <CardDescription>
            Connection status and last sync time for every provider.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Provider</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last sync</TableHead>
                <TableHead>Last error</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {integrations.map((integration) => (
                <TableRow key={integration.provider}>
                  <TableCell className="font-medium">{integration.display_name}</TableCell>
                  <TableCell>
                    <StatusBadge status={integration.status} />
                  </TableCell>
                  <TableCell>
                    {integration.last_sync_at
                      ? new Date(integration.last_sync_at).toLocaleString("en-PK")
                      : "—"}
                  </TableCell>
                  <TableCell className="max-w-xs truncate text-muted-foreground">
                    {integration.last_error ?? "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Courier connectivity</CardTitle>
          <CardDescription>
            Booking and tracking adapters for Leopards, PostEx, TCS and Trax.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Courier</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last sync</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {couriers.map((courier) => (
                <TableRow key={courier.provider}>
                  <TableCell className="font-medium">{courier.display_name}</TableCell>
                  <TableCell>
                    <StatusBadge status={courier.status} />
                  </TableCell>
                  <TableCell>
                    {courier.last_sync_at
                      ? new Date(courier.last_sync_at).toLocaleString("en-PK")
                      : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Recent courier booking activity</CardTitle>
          <CardDescription>
            Every courier booking attempt and its outcome (spec 11). Failures persist here after the on-screen toast is
            gone. Most recent 50.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {courierBookingLog && courierBookingLog.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Outcome</TableHead>
                  <TableHead>Courier</TableHead>
                  <TableHead>Order</TableHead>
                  <TableHead>CN # / Error</TableHead>
                  <TableHead>When</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {courierBookingLog.map((row) => {
                  const failed = row.action === "courier.book_failed";
                  return (
                    <TableRow key={row.id}>
                      <TableCell>
                        {failed ? (
                          <Badge variant="destructive">Failed</Badge>
                        ) : (
                          <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Booked</Badge>
                        )}
                      </TableCell>
                      <TableCell className="capitalize">{row.after?.courier ?? "—"}</TableCell>
                      <TableCell>{row.after?.order_number ?? "—"}</TableCell>
                      <TableCell className="max-w-md truncate text-muted-foreground">
                        {failed ? row.after?.error ?? "—" : row.after?.cn_number ?? "—"}
                      </TableCell>
                      <TableCell>{new Date(row.created_at).toLocaleString("en-PK")}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">No courier bookings recorded yet.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Webhook dead-letter queue</CardTitle>
          <CardDescription>
            Inbound webhooks that failed after all retries (spec 10). Most recent 50.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {failedWebhooks && failedWebhooks.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Provider</TableHead>
                  <TableHead>Topic</TableHead>
                  <TableHead>Error</TableHead>
                  <TableHead>Received</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {failedWebhooks.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="font-medium">{row.provider}</TableCell>
                    <TableCell>{row.topic ?? "—"}</TableCell>
                    <TableCell className="max-w-md truncate text-muted-foreground">
                      {row.error ?? "—"}
                    </TableCell>
                    <TableCell>{new Date(row.created_at).toLocaleString("en-PK")}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">No failed webhooks. Everything is flowing.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Rejected webhooks</CardTitle>
          <CardDescription>
            Inbound webhooks turned away because their signature or shared secret did not verify. A
            few of these are normal — scanners probe public webhook URLs, and this app&apos;s own
            contract tests forge signatures on purpose. A steady count from one provider means that
            provider&apos;s secret does not match, and its updates are being dropped.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {rejectedWebhooks.length > 0 ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Provider</TableHead>
                  <TableHead>Rejected</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead>Most recent</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rejectedWebhooks.map((row) => (
                  <TableRow key={row.provider}>
                    <TableCell className="font-medium">{row.provider}</TableCell>
                    <TableCell>{row.n}</TableCell>
                    <TableCell className="max-w-md truncate text-muted-foreground">
                      {row.error ?? "—"}
                    </TableCell>
                    <TableCell>{new Date(row.newest).toLocaleString("en-PK")}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-muted-foreground">
              No rejected webhooks. Every inbound webhook authenticated correctly.
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function HealthBadge({ result }: { result: HealthCheckResult }) {
  return result.ok ? (
    <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Connected</Badge>
  ) : (
    <Badge variant="destructive">Unreachable</Badge>
  );
}

function StatusBadge({ status }: { status: string }) {
  switch (status) {
    case "connected":
      return <Badge className="bg-green-100 text-green-800 hover:bg-green-100">Connected</Badge>;
    case "error":
    case "expired":
      return <Badge variant="destructive">{status === "error" ? "Error" : "Expired"}</Badge>;
    default:
      return <Badge variant="secondary">Disconnected</Badge>;
  }
}
