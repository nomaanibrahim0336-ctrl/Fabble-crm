/**
 * Identity resolution (spec 4.3).
 *
 * The implementation moved to `@fabble/shared` in step 5B so the worker can
 * reuse the exact same phone-merge logic (apps/worker cannot import from
 * apps/web). This module re-exports it so existing web call-sites keep
 * working unchanged.
 *
 * Pass the SERVICE-ROLE admin client (`createAdminClient()`) from webhook
 * ingestion paths — there is no user session and RLS has no system policy.
 */
export {
  upsertCustomerByIdentity,
  type CustomerIdentity,
  type SupabaseLikeClient,
} from "@fabble/shared";
