create extension if not exists pgcrypto;
do $$ begin
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists (select from pg_roles where rolname='anon') then create role anon; end if;
  if not exists (select from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end; $$;
create or replace function public.is_active_user() returns boolean language sql stable as $$ select true $$;
create or replace function public.has_role(p_roles text[]) returns boolean language sql stable as $$ select true $$;
create table public.profiles (id uuid primary key default gen_random_uuid(), role text);
create table public.customers (id uuid primary key default gen_random_uuid(), name text, phone text);
create table public.shipments (id uuid primary key default gen_random_uuid(), order_id uuid, cod_amount numeric(12,2));
