-- =============================================================================
-- Migration 2: Identity & access (spec 4.1) — profiles, audit_log
-- + RBAC helper functions used by all RLS policies (spec section 7)
-- =============================================================================

-- Users live in Supabase Auth (auth.users); profiles holds app-level identity.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text,
  role text not null default 'viewer'
    check (role in ('owner', 'manager', 'agent', 'viewer')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.profiles is
  'App profile per auth.users row. role drives RBAC (spec section 7).';

create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

-- Append-only audit trail. No updated_at: rows are never updated.
-- user_id intentionally has no FK so system/worker actions (no profile) and
-- entries for deleted users are preserved.
create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid,
  action text not null,            -- 'order.status_changed', 'courier.booked', ...
  entity_type text,
  entity_id uuid,
  before jsonb,
  after jsonb,
  created_at timestamptz not null default now()
);

comment on table public.audit_log is
  'Append-only audit trail of every write to orders, inventory, ads, integrations, COD settlement (spec section 9.6).';

create index audit_log_entity_idx on public.audit_log (entity_type, entity_id);
create index audit_log_user_id_idx on public.audit_log (user_id);
create index audit_log_created_at_idx on public.audit_log (created_at desc);

-- Lock both tables down immediately; policies arrive in the final migration.
alter table public.profiles enable row level security;
alter table public.audit_log enable row level security;

-- -----------------------------------------------------------------------------
-- RBAC helpers
-- SECURITY DEFINER so reading profiles inside a profiles RLS policy does not
-- recurse. STABLE so the planner caches the result per statement.
-- Returns NULL for deactivated users, unauthenticated calls, and the service
-- role (auth.uid() is NULL there) — service-role access bypasses RLS anyway.
-- -----------------------------------------------------------------------------
create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role
  from public.profiles
  where id = auth.uid()
    and is_active = true;
$$;

comment on function public.current_user_role() is
  'Role of the calling user from profiles (NULL if inactive/unauthenticated). SECURITY DEFINER to avoid recursive RLS.';

create or replace function public.has_role(allowed text[])
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(public.current_user_role() = any (allowed), false);
$$;

comment on function public.has_role(text[]) is
  'True when the calling user is active and their role is in the allowed list.';

create or replace function public.is_active_user()
returns boolean
language sql
stable
set search_path = public
as $$
  select public.current_user_role() is not null;
$$;

comment on function public.is_active_user() is
  'True when the caller has an active profile (any role). Used for read policies.';

-- Helpers are evaluated inside RLS policies for any logged-in user.
grant execute on function public.current_user_role() to authenticated;
grant execute on function public.has_role(text[]) to authenticated;
grant execute on function public.is_active_user() to authenticated;
