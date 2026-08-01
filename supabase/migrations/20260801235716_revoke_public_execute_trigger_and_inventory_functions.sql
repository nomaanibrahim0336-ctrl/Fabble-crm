-- Security hardening (Phase 2 of the pending-work audit): tighten EXECUTE
-- grants on SECURITY DEFINER functions flagged by the live Supabase security
-- advisor as callable by anon/authenticated via the auto-exposed PostgREST
-- RPC surface (every function in the `public` schema is reachable at
-- /rest/v1/rpc/<name> unless EXECUTE is explicitly revoked).
--
-- adjust_inventory_level: already self-guards internally via
-- has_role(array['owner','manager']) -- for anon/no-session callers,
-- current_user_role() resolves to null (no profiles row for a null
-- auth.uid()), has_role() coalesces that to false, and the function raises
-- 42501 insufficient_privilege. So this was never an active exploit, but
-- the PUBLIC/anon EXECUTE grant is unnecessary attack surface (defense in
-- depth, matching the pattern already used for the pl_* accounting
-- functions in this repo). The web API route calls this via a real user
-- session (`authenticated` role), so that grant is kept.
revoke execute on function public.adjust_inventory_level(uuid, uuid, integer, text, text, uuid, numeric) from public;
revoke execute on function public.adjust_inventory_level(uuid, uuid, integer, text, text, uuid, numeric) from anon;

-- enforce_cod_settlement_role / handle_new_user: both `RETURNS trigger`,
-- fired only via their attached triggers
-- (trg_shipments_cod_settlement_guard on public.shipments,
-- trg_on_auth_user_created on auth.users). Postgres trigger invocation does
-- NOT require the firing role to hold EXECUTE on the trigger function --
-- only the underlying table's DML privilege matters -- so revoking EXECUTE
-- here has zero effect on either trigger's normal operation. It only closes
-- the (largely theoretical -- Postgres rejects direct invocation of a
-- trigger-type function outside real trigger context) direct-RPC-callable
-- surface the advisor flagged.
revoke execute on function public.enforce_cod_settlement_role() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- current_user_role is intentionally left untouched: it's meant to be
-- broadly callable (anon included) for role introspection, only ever
-- returns the caller's own role (or null) via auth.uid(), has no write
-- path, and is used by RLS-adjacent client code. No privilege-escalation
-- risk, so no grant change needed.
