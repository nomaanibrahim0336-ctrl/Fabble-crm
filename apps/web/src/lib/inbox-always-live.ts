/**
 * Always-live inbox catch-up — re-exports the shared sync-always-live helper
 * so existing call sites keep working.
 */
export { enqueueInboxSyncOnActivity } from "@/lib/sync-always-live";
