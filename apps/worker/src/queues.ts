import { Queue } from "bullmq";
import type IORedis from "ioredis";
import {
  QUEUE_NAMES,
  type AutomationQueueJob,
  type MessageSendJob,
  type SyncQueueJob,
  type WebhookIngestJob,
} from "@fabble/shared";

export interface AppQueues {
  webhookIngest: Queue<WebhookIngestJob>;
  syncJobs: Queue<SyncQueueJob>;
  messageSend: Queue<MessageSendJob>;
  courierTrackingPoll: Queue;
  automations: Queue<AutomationQueueJob>;
}

/**
 * Creates the BullMQ queues used across Fabble CRM.
 * Producers (the web app or this worker) enqueue jobs onto these.
 */
export function createQueues(connection: IORedis): AppQueues {
  return {
    webhookIngest: new Queue<WebhookIngestJob>(QUEUE_NAMES.WEBHOOK_INGEST, { connection }),
    syncJobs: new Queue<SyncQueueJob>(QUEUE_NAMES.SYNC_JOBS, { connection }),
    messageSend: new Queue<MessageSendJob>(QUEUE_NAMES.MESSAGE_SEND, { connection }),
    courierTrackingPoll: new Queue(QUEUE_NAMES.COURIER_TRACKING_POLL, {
      connection,
    }),
    automations: new Queue<AutomationQueueJob>(QUEUE_NAMES.AUTOMATIONS, { connection }),
  };
}
