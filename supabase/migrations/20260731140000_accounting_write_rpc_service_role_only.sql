-- =============================================================================
-- Migration: lock down the accounting-v2 write RPCs and their trigger functions
--
-- Same root cause as 20260731130000: the accounting hardening pass revoked
-- EXECUTE from `anon` but not from `PUBLIC`, and `anon` inherits through
-- PUBLIC. Verified against the deployed database with only the publishable
-- anon key and no session:
--
--   POST /rest/v1/rpc/process_return              -> 204 (executed)
--   POST /rest/v1/rpc/record_inventory_purchase   -> 409 foreign-key violation
--                                                    (i.e. it reached the INSERT)
--
-- Neither has an internal authorization check, so an unauthenticated caller
-- could process refunds/returns against a known order id, or inject inventory
-- movements that corrupt weighted-average cost and therefore COGS. Contrast
-- adjust_inventory_level(), which returned 42501 insufficient_privilege because
-- it does guard itself with has_role() -- it is deliberately left as-is.
--
-- Neither function has any application caller: both exist only in the
-- accounting_v2 migrations, so revoking is a pure tightening.
--
-- apply_weighted_average_cost() and stamp_order_item_cost() are trigger-only.
-- Postgres does not check EXECUTE on a trigger function when the trigger fires,
-- so revoking is safe. Confirmed empirically before writing this migration: in
-- an aborted transaction with EXECUTE revoked from public/anon/authenticated,
-- an insert into inventory_movements still fired apply_weighted_average_cost()
-- and updated variants.avg_cost.
--
-- Deliberately NOT touched:
--   current_user_role()          -- evaluated inside RLS policies, so revoking
--                                   EXECUTE would break every policy that calls
--                                   it for signed-in users.
--   handle_new_user(),
--   enforce_cod_settlement_role() -- pre-existing trigger functions outside this
--                                   change's scope; not callable to any effect.
-- =============================================================================

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'process_return(uuid, numeric, uuid)',
    'record_inventory_purchase(uuid, uuid, integer, numeric, uuid)'
  ]
  loop
    execute format('revoke execute on function public.%s from public', fn);
    execute format('revoke execute on function public.%s from anon', fn);
    execute format('revoke execute on function public.%s from authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;

  -- Trigger-only: no role needs EXECUTE for the triggers to fire.
  foreach fn in array array[
    'apply_weighted_average_cost()',
    'stamp_order_item_cost()'
  ]
  loop
    execute format('revoke execute on function public.%s from public', fn);
    execute format('revoke execute on function public.%s from anon', fn);
    execute format('revoke execute on function public.%s from authenticated', fn);
  end loop;
end
$$;

comment on function public.process_return(uuid, numeric, uuid) is
  'Processes a return/refund and restocks inventory. Service-role only: SECURITY DEFINER with no internal authorization check, so it must never be reachable from anon or authenticated REST callers.';
comment on function public.record_inventory_purchase(uuid, uuid, integer, numeric, uuid) is
  'Records a stock purchase at unit cost, feeding the weighted-average-cost trigger. Service-role only: SECURITY DEFINER with no internal authorization check.';
