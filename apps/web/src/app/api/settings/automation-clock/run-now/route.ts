import { NextResponse } from "next/server";
import { z } from "zod";
import { AUTOMATION_JOB_OPTIONS, SYNC_JOB_OPTIONS } from "@fabble/shared";

import { apiError, requireRole } from "@/lib/api-auth";
import { getAutomationsQueue, getSyncJobsQueue } from "@/lib/queue";

export const dynamic = "force-dynamic";

/**
 * Every manually-triggerable scan/sweep job, keyed by the same `kind` string
 * each handler dispatches on (packages/shared/src/jobs.ts). Two lists so this
 * route knows which BullMQ queue + job name to use for each — everything
 * here already runs on its own cron; "Run now" just enqueues one ad-hoc copy
 * so a test doesn't have to wait for the schedule to fire.
 *
 * `customerFacing: true` jobs can enqueue automation actions that message a
 * real customer (WhatsApp send, etc.) — the UI shows a confirmation dialog
 * before calling this route for those. This route re-checks the flag itself
 * rather than trusting the client, since the confirmation is a UX nicety,
 * not the security boundary (that's `requireRole` below).
 */
const SYNC_JOBS = {
  "reconcile-scan": { customerFacing: false },
  "shopify-sync": { customerFacing: false },
  "courier-tracking-poll": { customerFacing: false },
  "meta-insights-scan": { customerFacing: false },
  "meta-token-refresh-scan": { customerFacing: false },
  "stranded-webhook-sweep": { customerFacing: false },
  "inbox-sync": { customerFacing: false },
} as const;

const AUTOMATION_JOBS = {
  "automation-no-confirmation-scan": { customerFacing: true },
  "cart-abandoned-scan": { customerFacing: true },
  "daily-summary": { customerFacing: true },
  "fulfillment-automation-sweep": { customerFacing: true },
  "automation-schedule-tick": { customerFacing: true },
} as const;

type SyncJobKind = keyof typeof SYNC_JOBS;
type AutomationJobKind = keyof typeof AUTOMATION_JOBS;
type RunNowKind = SyncJobKind | AutomationJobKind;

const ALL_KINDS = { ...SYNC_JOBS, ...AUTOMATION_JOBS } as Record<
  RunNowKind,
  { customerFacing: boolean }
>;

const bodySchema = z.object({
  kind: z.enum(Object.keys(ALL_KINDS) as [RunNowKind, ...RunNowKind[]]),
  /** Client must explicitly ack the confirm dialog for customer-facing jobs. */
  confirmed: z.boolean().optional(),
});

function isSyncJobKind(kind: RunNowKind): kind is SyncJobKind {
  return kind in SYNC_JOBS;
}

/**
 * POST /api/settings/automation-clock/run-now — manually fire one scheduled
 * scan/sweep immediately instead of waiting for its cron, e.g. for testing a
 * fix without sitting through a 3h courier-poll interval. Same
 * `automations.edit` gate as the clock settings themselves.
 */
export async function POST(request: Request) {
  const check = await requireRole("automations.edit");
  if (!check.ok) return check.response;

  const body = await request.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return apiError(400, "INVALID_BODY", parsed.error.issues[0]?.message ?? "Invalid body.");
  }

  const { kind, confirmed } = parsed.data;
  const meta = ALL_KINDS[kind];
  if (meta.customerFacing && !confirmed) {
    return apiError(
      409,
      "CONFIRMATION_REQUIRED",
      `${kind} can message real customers. Pass confirmed:true after showing a warning.`,
    );
  }

  // jobId includes a timestamp (not just `kind`) so repeated manual runs each
  // get their own entry instead of colliding with the job's own repeatable
  // jobId or a previous manual run still in the queue.
  const jobId = `manual|${kind}|${Date.now()}`;

  try {
    if (isSyncJobKind(kind)) {
      await getSyncJobsQueue().add(kind, { kind }, { ...SYNC_JOB_OPTIONS, jobId });
    } else {
      await getAutomationsQueue().add(kind, { kind }, { ...AUTOMATION_JOB_OPTIONS, jobId });
    }
  } catch (error) {
    return apiError(
      502,
      "ENQUEUE_FAILED",
      error instanceof Error ? error.message : "Failed to enqueue job.",
    );
  }

  return NextResponse.json({ ok: true, kind, jobId });
}
