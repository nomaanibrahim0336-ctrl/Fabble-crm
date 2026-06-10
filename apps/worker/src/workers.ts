import { Worker, type Job } from "bullmq";
import type IORedis from "ioredis";
import { QUEUE_NAMES, type QueueName } from "@fabble/shared";

/**
 * Stub processors. Real processing logic (Shopify/Meta/WhatsApp ingestion,
 * periodic syncs, outbound messaging, courier tracking polling) will be
 * implemented in later steps.
 */
function stubProcessor(queueName: QueueName) {
  return async (job: Job): Promise<void> => {
    console.log(
      `[${queueName}] received job ${job.id ?? "?"} (${job.name}) - stub processor, no-op`,
    );
  };
}

export function registerWorkers(connection: IORedis): Worker[] {
  const queueNames: QueueName[] = [
    QUEUE_NAMES.WEBHOOK_INGEST,
    QUEUE_NAMES.SYNC_JOBS,
    QUEUE_NAMES.MESSAGE_SEND,
    QUEUE_NAMES.COURIER_TRACKING_POLL,
  ];

  return queueNames.map((queueName) => {
    const worker = new Worker(queueName, stubProcessor(queueName), {
      connection,
    });

    worker.on("ready", () => {
      console.log(`[${queueName}] worker ready`);
    });
    worker.on("failed", (job, err) => {
      console.error(`[${queueName}] job ${job?.id ?? "?"} failed:`, err);
    });

    return worker;
  });
}
