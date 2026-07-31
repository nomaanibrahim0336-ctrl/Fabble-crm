-- =============================================================================
-- Migration: make the P&L RPCs service-role only (close unauthenticated access)
--
-- A live-DB audit found every `pl_*` function callable by `anon` -- i.e. by
-- anyone holding the publishable key, which ships in the browser bundle, with
-- no session at all. Because these functions are SECURITY DEFINER they bypass
-- RLS, so the whole company P&L (revenue, discounts, COGS, margins, marketing
-- spend, overheads, tax) was readable by the public internet. Verified against
-- the deployed database: `POST /rest/v1/rpc/pl_net_revenue` with only the anon
-- key returned 200 and a result row, while `GET /rest/v1/orders` correctly
-- returned [] under RLS.
--
-- Two causes, both fixed here:
--
--   1. 20260731110000_accounting_security_hardening.sql revoked EXECUTE from
--      `anon` but never from `PUBLIC`. Postgres grants EXECUTE to PUBLIC by
--      default on CREATE FUNCTION, and `anon` is a member of PUBLIC, so the
--      grant it inherited survived. The ACLs still read `=X/postgres` (the
--      leading `=` being the PUBLIC entry) for every pl_* function.
--      20260728140000_revoke_public_execute_on_service_only_rpcs.sql got this
--      right; the accounting pass did not.
--
--   2. pl_order_delivered_at is newer than that hardening pass (added by
--      20260731120000_accounting_delivered_revenue.sql) and was never covered
--      at all -- it still carried an explicit `anon=X` grant and an unpinned
--      search_path.
--
-- SCOPE: this migration revokes PUBLIC and anon only. It is safe to apply ahead
-- of any deploy, because the currently released build reaches these functions
-- with the user's session (the `authenticated` role), which keeps its grant
-- here. Revoking `authenticated` as well is deploy-coupled and therefore split
-- out into 20260731150000_accounting_rpc_revoke_authenticated_execute.sql,
-- which must land together with the admin-client change to
-- GET /api/accounting/summary.
-- =============================================================================

-- pl_order_delivered_at was missed by the earlier hardening pass entirely.
alter function public.pl_order_delivered_at(p_order_id uuid) set search_path = public;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'pl_net_revenue(date, date)',
    'pl_cogs(date, date)',
    'pl_marketing(date, date)',
    'pl_outbound_logistics(date, date)',
    'pl_pps_fees(date, date)',
    'pl_failed_delivery(date, date)',
    'pl_commissions(date, date)',
    'pl_fixed_overheads(date, date)',
    'pl_tax_expense(date, date)',
    'pl_order_count(date, date)',
    'pl_order_delivered_at(uuid)'
  ]
  loop
    -- Revoking PUBLIC is the operative statement: anon inherits EXECUTE
    -- through it, so revoking anon on its own is not enough.
    execute format('revoke execute on function public.%s from public', fn);
    execute format('revoke execute on function public.%s from anon', fn);
    execute format('grant execute on function public.%s to service_role', fn);
    -- Held until the admin-client deploy; see 20260731150000.
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end
$$;

comment on function public.pl_order_delivered_at(uuid) is
  'First delivery timestamp for an order (shipment.delivered_at, else created_at when status=delivered). Service-role only: SECURITY DEFINER helper behind the P&L RPCs, reached through GET /api/accounting/summary which gates on requireRole("view").';
