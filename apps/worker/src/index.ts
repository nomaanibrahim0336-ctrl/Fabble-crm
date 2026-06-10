import { APP_NAME } from "@fabble/shared";
import { createRedisConnection } from "./connection";
import { createQueues } from "./queues";
import { registerWorkers } from "./workers";

async function main(): Promise<void> {
  console.log(`${APP_NAME} worker starting...`);

  const connection = createRedisConnection();

  connection.on("connect", () => {
    console.log("Connected to Redis");
  });
  connection.on("error", (err) => {
    console.error("Redis connection error:", err.message);
  });

  const queues = createQueues(connection);
  console.log(
    "Registered queues:",
    Object.values(queues)
      .map((q) => q.name)
      .join(", "),
  );

  const workers = registerWorkers(connection);
  console.log(`Registered ${workers.length} stub workers. Waiting for jobs...`);

  // NOTE: cron-based repeatable jobs for "sync-jobs" and
  // "courier-tracking-poll" will be scheduled here in a later step.

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`Received ${signal}, shutting down...`);
    await Promise.allSettled(workers.map((w) => w.close()));
    await Promise.allSettled(Object.values(queues).map((q) => q.close()));
    connection.disconnect();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((err) => {
  console.error("Worker failed to start:", err);
  process.exit(1);
});
