-- =============================================================================
-- Migration 22: Lock down function privileges flagged by the security advisor.
--
-- Postgres grants EXECUTE on new functions to PUBLIC by default, which
-- PostgREST then exposes as anon/authenticated-callable RPCs
-- (/rest/v1/rpc/<fn>) regardless of any narrower `grant ... to authenticated`
-- added alongside. Revoke the PUBLIC grant (and any anon grant) on every
-- function so only the intended roles can call them, and tighten
-- set_updated_at's search_path per the linter.
-- =============================================================================

-- Trigger-only functions: never need to be callable via RPC by anon or
-- authenticated. Trigger invocation does not require EXECUTE privilege.
revoke execute on function public.set_updated_at() from public, anon, authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.enforce_cod_settlement_role() from public, anon, authenticated;
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;

-- set_updated_at: pin search_path per linter (function_search_path_mutable).
alter function public.set_updated_at() set search_path = public;

-- RBAC helpers / RPCs: keep authenticated access (used by the app and RLS
-- policies), but anon must not be able to call them.
revoke execute on function public.current_user_role() from public, anon;
revoke execute on function public.has_role(text[]) from public, anon;
revoke execute on function public.is_active_user() from public, anon;
revoke execute on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid) from public, anon;
revoke execute on function public.generate_order_number() from public, anon;

grant execute on function public.current_user_role() to authenticated;
grant execute on function public.has_role(text[]) to authenticated;
grant execute on function public.is_active_user() to authenticated;
grant execute on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid) to authenticated;
grant execute on function public.generate_order_number() to authenticated;
