/** Application-wide constants shared between the web app and the worker. */

export const APP_NAME = "Fabble CRM";

/** BullMQ queue names used by the worker service and job producers. */
export const QUEUE_NAMES = {
  WEBHOOK_INGEST: "webhook-ingest",
  SYNC_JOBS: "sync-jobs",
  MESSAGE_SEND: "message-send",
  COURIER_TRACKING_POLL: "courier-tracking-poll",
  AUTOMATIONS: "automations",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

/** Default currency for the store (Pakistani Rupee). */
export const DEFAULT_CURRENCY = "PKR";
