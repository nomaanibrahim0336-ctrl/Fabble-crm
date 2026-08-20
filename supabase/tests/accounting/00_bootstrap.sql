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
-- Stub of the real shipments table (20250101000600_shipments.sql), which is
-- not applied here because it drags in FKs/triggers this suite doesn't test.
-- `status` + `delivered_at` are load-bearing, not decorative: since
-- 20260731120000_accounting_delivered_revenue.sql the P&L functions
-- recognize revenue on DELIVERY via pl_order_delivered_at(), which reads
-- exactly those two columns. The stub predated that rewrite and still only
-- had (id, order_id, cod_amount), so pl_suite.sql -- updated alongside the
-- rewrite to insert status/delivered_at/courier -- aborted at TEST 2 with
-- `column "status" of relation "shipments" does not exist`.
create table public.shipments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid,
  status text,
  delivered_at timestamptz,
  courier text,
  cod_amount numeric(12,2)
);
