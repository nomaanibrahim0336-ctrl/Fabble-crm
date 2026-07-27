/**
 * server-only — AWS ECS helpers for scaling the background worker task.
 *
 * Reads ECS_CLUSTER, ECS_SERVICE, AWS_REGION, AWS_ACCESS_KEY_ID,
 * AWS_SECRET_ACCESS_KEY from the environment. When these are not set every
 * function is a no-op so local / Vercel-preview builds work without AWS.
 */

import {
  ECSClient,
  UpdateServiceCommand,
  DescribeServicesCommand,
} from "@aws-sdk/client-ecs";

export interface EcsConfig {
  region: string;
  cluster: string;
  service: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}

export function getEcsConfigFromEnv(): EcsConfig | null {
  const region = process.env.AWS_REGION;
  const cluster = process.env.ECS_CLUSTER;
  const service = process.env.ECS_SERVICE;
  if (!region || !cluster || !service) return null;
  return {
    region,
    cluster,
    service,
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
  };
}

function buildEcsClient(cfg: EcsConfig): ECSClient {
  return new ECSClient({
    region: cfg.region,
    ...(cfg.accessKeyId && cfg.secretAccessKey
      ? {
          credentials: {
            accessKeyId: cfg.accessKeyId,
            secretAccessKey: cfg.secretAccessKey,
          },
        }
      : {}),
  });
}

/** Set the ECS service desired-count to `count` (0 = off, 1 = on). */
export async function setWorkerDesiredCount(count: number): Promise<void> {
  const cfg = getEcsConfigFromEnv();
  if (!cfg) return; // ECS not configured — local/preview env
  const client = buildEcsClient(cfg);
  try {
    await client.send(
      new UpdateServiceCommand({
        cluster: cfg.cluster,
        service: cfg.service,
        desiredCount: count,
      }),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `ECS UpdateService failed for ${cfg.cluster}/${cfg.service} (desiredCount=${count}): ${message}`,
    );
  }
}

export interface WorkerStatus {
  configured: boolean;
  running: boolean;
  runningCount: number;
  desiredCount: number;
}

/** Return the current running/desired task counts for the ECS service. */
export async function getWorkerStatus(): Promise<WorkerStatus> {
  const cfg = getEcsConfigFromEnv();
  if (!cfg) return { configured: false, running: false, runningCount: 0, desiredCount: 0 };
  try {
    const client = buildEcsClient(cfg);
    const res = await client.send(
      new DescribeServicesCommand({ cluster: cfg.cluster, services: [cfg.service] }),
    );
    const svc = res.services?.[0];
    if (!svc) return { configured: true, running: false, runningCount: 0, desiredCount: 0 };
    return {
      configured: true,
      running: (svc.runningCount ?? 0) > 0,
      runningCount: svc.runningCount ?? 0,
      desiredCount: svc.desiredCount ?? 0,
    };
  } catch {
    return { configured: true, running: false, runningCount: 0, desiredCount: 0 };
  }
}
