-- =============================================================================
-- Migration: revoke anon/authenticated EXECUTE on three service-role-only RPCs
--
-- Live-DB audit (Supabase security advisor, cross-checked with
-- has_function_privilege()) found three SECURITY DEFINER functions callable
-- by the public `anon` key -- which ships in the browser bundle as
-- NEXT_PUBLIC_SUPABASE_ANON_KEY, so "anon-executable" means "callable by
-- anyone on the internet, no session required":
--
--   upsert_customer_by_phone(jsonb)   -- create/overwrite a customer row
--                                          keyed by phone, bypassing RLS
--   upsert_inbound_conversation(...)  -- inject a fake inbox conversation
--   generate_order_number()           -- pull from the order-number sequence
--
-- None of the three has an internal has_role()/auth.uid() guard (unlike
-- adjust_inventory_level(), which raises 42501 for non-owner/manager
-- callers). Every real caller of all three is server-side, using the
-- service-role admin client:
--   - upsert_customer_by_phone: packages/shared/src/identity.ts (only
--     reached from webhook/inbound handlers behind their own verification)
--   - upsert_inbound_conversation: apps/web .../inbound/manychat/lead/route.ts
--     and apps/worker .../handlers/whatsapp/index.ts
--   - generate_order_number: apps/web orders/route.ts,
--     inbound/manychat/order/route.ts, packages/couriers's
--     leopards-reconcile.ts / postex-reconcile.ts
-- None of them are called from a browser/anon context. Revoking anon and
-- authenticated EXECUTE is therefore a pure security tightening with no
-- functional change -- the same grant shape adjust_committed_inventory
-- already uses correctly.
--
-- 20260727120000_generate_order_number_service_role.sql added the
-- service_role grant this function needed but never revoked the
-- pre-existing anon/authenticated grants, which is what left it exposed.
-- =============================================================================

revoke execute on function public.upsert_customer_by_phone(jsonb) from public;
revoke execute on function public.upsert_customer_by_phone(jsonb) from anon;
revoke execute on function public.upsert_customer_by_phone(jsonb) from authenticated;
grant execute on function public.upsert_customer_by_phone(jsonb) to service_role;

revoke execute on function public.upsert_inbound_conversation(uuid, text, text, text, timestamptz) from public;
revoke execute on function public.upsert_inbound_conversation(uuid, text, text, text, timestamptz) from anon;
revoke execute on function public.upsert_inbound_conversation(uuid, text, text, text, timestamptz) from authenticated;
grant execute on function public.upsert_inbound_conversation(uuid, text, text, text, timestamptz) to service_role;

revoke execute on function public.generate_order_number() from public;
revoke execute on function public.generate_order_number() from anon;
revoke execute on function public.generate_order_number() from authenticated;
grant execute on function public.generate_order_number() to service_role;

comment on function public.upsert_customer_by_phone(jsonb) is
  'Atomic get-or-create by phone (identity resolution, spec load-test F1/F2). Service-role only: called server-side by inbound webhook/lead handlers that have already authenticated the request via their own signature/secret check.';
comment on function public.upsert_inbound_conversation(uuid, text, text, text, timestamptz) is
  'Upserts an inbox conversation on inbound contact. Service-role only: called server-side from ManyChat lead intake and the WhatsApp inbound handler, both behind their own request verification.';
comment on function public.generate_order_number() is
  'Pulls the next HUB-#### order number from orders_hub_number_seq. Service-role only: called server-side when creating an order (API route behind requireRole, or worker/courier-portal reconcile).';
