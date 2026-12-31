import { getSyncJobsQueue } from "@/lib/queue";

export type CourierWorkerHealth = "connected" | "not_detected" | "unknown";

/** Redis client listing identifies queue consumers, not their host or version. */
export async function checkCourierWorker(): Promise<CourierWorkerHealth> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const clients = await Promise.race([
      getSyncJobsQueue().getWorkers(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Worker check timed out")), 3000);
      }),
    ]);
    // BullMQ returns a sentinel instead of throwing when CLIENT LIST is unsupported.
    if (clients.some((client) => client.name === "GCP does not support client list")) return "unknown";
    return clients.length > 0 ? "connected" : "not_detected";
  } catch {
    return "unknown";
  } finally {
    if (timer) clearTimeout(timer);
  }
}
