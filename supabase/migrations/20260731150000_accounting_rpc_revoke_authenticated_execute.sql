-- =============================================================================
-- Migration: finish locking the P&L RPCs down to service_role
--
-- DEPLOY-COUPLED. Apply this together with (or after) the release that switches
-- GET /api/accounting/summary to the service-role admin client. Applying it
-- against an older build takes the Accounting P&L page down, because that build
-- calls the pl_* functions with the user's session -- i.e. as `authenticated`.
--
-- 20260731130000 already removed the dangerous part: PUBLIC and anon can no
-- longer execute these functions, so the company P&L is not readable by
-- unauthenticated callers. What remains is the narrower exposure that any
-- signed-in role can call them directly over REST, bypassing the
-- requireRole("view") gate on the API route. That matters because signups
-- self-provision a `viewer` profile via handle_new_user(), so "authenticated"
-- is not equivalent to "staff".
--
-- After this runs, the API route is the single gate in front of the P&L.
-- =============================================================================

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
    execute format('revoke execute on function public.%s from authenticated', fn);
  end loop;
end
$$;
