-- =============================================================================
-- Migration: accounting / P&L security hardening (search_path + anon execute)
--
-- NOTE ON PROVENANCE: this migration was applied directly to the live database
-- (recorded there as `20260731065152_accounting_security_hardening`) but was
-- never committed, so the repo could not rebuild the deployed schema. It is
-- reproduced here verbatim to close that drift. Its `revoke ... from anon`
-- statements are INCOMPLETE on their own -- they leave the default PUBLIC
-- execute grant in place, so anon still inherits EXECUTE. The follow-up
-- migration 20260731130000_accounting_rpc_revoke_public_execute.sql is what
-- actually closes the hole; keep both so the history replays faithfully.
-- =============================================================================

-- ── 1. Pin search_path ───────────────────────────────────────────────────────

alter function public.pl_net_revenue(p_from date, p_to date) set search_path = public;
alter function public.pl_cogs(p_from date, p_to date) set search_path = public;
alter function public.pl_marketing(p_from date, p_to date) set search_path = public;
alter function public.pl_outbound_logistics(p_from date, p_to date) set search_path = public;
alter function public.pl_pps_fees(p_from date, p_to date) set search_path = public;
alter function public.pl_failed_delivery(p_from date, p_to date) set search_path = public;
alter function public.pl_commissions(p_from date, p_to date) set search_path = public;
alter function public.pl_fixed_overheads(p_from date, p_to date) set search_path = public;
alter function public.pl_tax_expense(p_from date, p_to date) set search_path = public;
alter function public.pl_order_count(p_from date, p_to date) set search_path = public;
alter function public.apply_weighted_average_cost() set search_path = public;
alter function public.stamp_order_item_cost() set search_path = public;
alter function public.record_inventory_purchase(
  p_variant_id uuid, p_location_id uuid, p_quantity integer,
  p_unit_cost numeric, p_user_id uuid
) set search_path = public;
alter function public.process_return(
  p_order_id uuid, p_refund_amount numeric, p_location_id uuid
) set search_path = public;
alter function public.adjust_inventory_level(
  p_variant_id uuid, p_location_id uuid, p_delta integer,
  p_reason text, p_reference_type text, p_reference_id uuid,
  p_unit_cost numeric
) set search_path = public;

-- ── 2. Revoke anon execute (REST-unauthenticated callers) ────────────────────

revoke execute on function public.pl_net_revenue(date, date) from anon;
revoke execute on function public.pl_cogs(date, date) from anon;
revoke execute on function public.pl_marketing(date, date) from anon;
revoke execute on function public.pl_outbound_logistics(date, date) from anon;
revoke execute on function public.pl_pps_fees(date, date) from anon;
revoke execute on function public.pl_failed_delivery(date, date) from anon;
revoke execute on function public.pl_commissions(date, date) from anon;
revoke execute on function public.pl_fixed_overheads(date, date) from anon;
revoke execute on function public.pl_tax_expense(date, date) from anon;
revoke execute on function public.pl_order_count(date, date) from anon;
revoke execute on function public.apply_weighted_average_cost() from anon;
revoke execute on function public.stamp_order_item_cost() from anon;
revoke execute on function public.record_inventory_purchase(uuid, uuid, integer, numeric, uuid) from anon;
revoke execute on function public.process_return(uuid, numeric, uuid) from anon;
revoke execute on function public.adjust_inventory_level(uuid, uuid, integer, text, text, uuid, numeric) from anon;

-- ── 3. Revoke authenticated execute on trigger/internal-only functions ───────

revoke execute on function public.stamp_order_item_cost() from authenticated;
revoke execute on function public.apply_weighted_average_cost() from authenticated;
revoke execute on function public.record_inventory_purchase(uuid, uuid, integer, numeric, uuid) from authenticated;
revoke execute on function public.process_return(uuid, numeric, uuid) from authenticated;
