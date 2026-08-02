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

  const [supabaseHealth, redisHealth, s3Health] = await Promise.all([
    checkSupabaseHealth(),
    checkRedisHealth(),
    checkS3Health(),
  ]);

  const { data: failedWebhooks, error: failedError } = await supabase
    .from("webhook_events")
    .select("id, provider, topic, error, created_at")
    .eq("status", "failed")
    .order("created_at", { ascending: false })
    .limit(50)
    .returns<FailedWebhookRow[]>();
  if (failedError) throw new Error(failedError.message);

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

      <QueueOpsCard />

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Infrastructure connectivity</CardTitle>
          <CardDescription>
            Live reachability of the services this deployment depends on — Supabase (database + auth), Redis
            (Upstash, queues + rate limiting) and, when configured, AWS S3 (object storage).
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
                <TableCell className="font-medium">Redis (Upstash)</TableCell>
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
