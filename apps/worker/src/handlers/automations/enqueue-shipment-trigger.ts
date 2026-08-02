import type { Queue } from "bullmq";
import {
  AUTOMATION_JOB_OPTIONS,
  log,
  type AutomationQueueJob,
  type AutomationTrigger,
  type AutomationTriggerJob,
  type OrderStatus,
} from "@fabble/shared";

/** Order statuses that map 1:1 onto shipment.* automation triggers. */
const ORDER_STATUS_TO_SHIPMENT_TRIGGER: Partial<Record<OrderStatus, AutomationTrigger>> = {
  out_for_delivery: "shipment.out_for_delivery",
  delivered: "shipment.delivered",
  failed_attempt: "shipment.failed_attempt",
};

/**
 * Best-effort enqueue of shipment.ofd / delivered / failed_attempt when a
 * courier status apply advances the order. Never throws — Redis hiccups must
 * not fail webhook/poll processing.
 */
export async function enqueueShipmentAutomationTrigger(
  automationsQueue: Queue<AutomationQueueJob> | undefined,
  orderId: string,
  targetOrderStatus: OrderStatus,
): Promise<void> {
  if (!automationsQueue) return;
  const trigger = ORDER_STATUS_TO_SHIPMENT_TRIGGER[targetOrderStatus];
  if (!trigger) return;

  const job: AutomationTriggerJob = { trigger, entityId: orderId };
  try {
    await automationsQueue.add(trigger, job, {
      ...AUTOMATION_JOB_OPTIONS,
      jobId: `${trigger}|${orderId}`,
    });
  } catch (error) {
    log("error", "worker.automations", "failed to enqueue shipment automation trigger", {
      orderId,
      trigger,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
