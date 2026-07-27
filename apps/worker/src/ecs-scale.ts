import { ECSClient, UpdateServiceCommand } from "@aws-sdk/client-ecs";
import { log } from "@fabble/shared";

/**
 * Sets ECS desired count to 0 after a manual/sync-now idle shutdown so the
 * service does not immediately start another task (desiredCount=1 + exit = restart loop).
 */
export async function scaleEcsWorkerToZero(): Promise<void> {
  const region = process.env.AWS_REGION;
  const cluster = process.env.ECS_CLUSTER;
  const service = process.env.ECS_SERVICE;
  if (!region || !cluster || !service) {
    log("info", "worker.ecs-scale", "ECS_CLUSTER/ECS_SERVICE not set — skip scale-to-zero");
    return;
  }

  const client = new ECSClient({
    region,
    ...(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
      ? {
          credentials: {
            accessKeyId: process.env.AWS_ACCESS_KEY_ID,
            secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
          },
        }
      : {}),
  });

  try {
    await client.send(
      new UpdateServiceCommand({
        cluster,
        service,
        desiredCount: 0,
      }),
    );
    log("info", "worker.ecs-scale", "ECS desired count set to 0", { cluster, service });
  } catch (err) {
    log("error", "worker.ecs-scale", "failed to scale ECS to zero", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
