-- =============================================================================
-- Migration: Supabase performance/security advisor cleanup
--
-- All four items below come directly from `get_advisors` on the live
-- project, verified before writing this migration (current policy/function
-- definitions pulled via pg_policies / pg_proc, not guessed).
--
-- 1. auth_rls_initplan (WARN, performance): profiles_select_active_or_self,
--    audit_log_insert_active, and both worker_settings policies call
--    auth.uid() directly in their qual/with_check. Postgres re-evaluates a
--    bare auth.<fn>() call once PER ROW scanned; wrapping it as
--    `(select auth.uid())` lets the planner hoist it into an InitPlan
--    computed once per statement instead. Not a correctness change --
--    auth.uid() is constant for the duration of one statement either way --
--    purely a per-row-scan cost fix, most visible on audit_log and profiles
--    as they grow. has_role()/is_active_user() (used elsewhere) are their
--    own STABLE SQL functions and weren't flagged by the advisor, so they're
--    untouched here.
--
-- 2. function_search_path_mutable (WARN, security): public.set_updated_at
--    has no fixed search_path, so it resolves unqualified identifiers
--    against whatever search_path the calling session has -- a role that
--    could set an earlier-priority schema with a same-named object could
--    redirect what the trigger actually touches. It's a trivial
--    `NEW.updated_at = now()` trigger with no unqualified references today,
--    so not currently exploitable, but pinning search_path is the
--    documented fix and costs nothing.
--
-- 3. extension_in_public (WARN, security): pg_trgm (used for the
--    ILIKE-search trigram indexes on orders/customers) is installed in the
--    public schema, where it's writable by anyone who can create objects
--    there. Moved to a dedicated `extensions` schema, matching Supabase's
--    own recommended layout -- functions/operators pg_trgm defines remain
--    resolvable because `extensions` is added to the database's default
--    search_path.
--
-- 4. multiple_permissive_policies (WARN, performance): ~10 tables each have
--    two separate PERMISSIVE SELECT policies for `authenticated`
--    (`<table>_select_active` and `<table>_write_managers`/`_write_ops`,
--    the latter granting SELECT as a side effect of also granting
--    INSERT/UPDATE/DELETE). Postgres must evaluate and OR every permissive
--    policy on every read. NOT collapsed in this migration: doing so
--    correctly means auditing each table's actual read intent (does an
--    owner/manager need to see *inactive* rows the `_select_active` policy
--    excludes?) rather than a mechanical merge, which risks silently
--    narrowing or widening read access. Left as a follow-up with the
--    per-table policy text pulled from pg_policies first.
-- =============================================================================

-- --- 1. auth_rls_initplan -----------------------------------------------------

alter policy profiles_select_active_or_self on public.profiles
  using (is_active_user() or (id = (select auth.uid())));

alter policy audit_log_insert_active on public.audit_log
  with check (is_active_user() and ((user_id is null) or (user_id = (select auth.uid()))));

alter policy "owner can read worker_settings" on public.worker_settings
  using (exists (select 1 from public.profiles where profiles.id = (select auth.uid()) and profiles.role = 'owner'));

alter policy "owner can update worker_settings" on public.worker_settings
  using (exists (select 1 from public.profiles where profiles.id = (select auth.uid()) and profiles.role = 'owner'));

-- --- 2. function_search_path_mutable ------------------------------------------

alter function public.set_updated_at() set search_path = public;

-- --- 3. extension_in_public ----------------------------------------------------

create schema if not exists extensions;
alter extension pg_trgm set schema extensions;
