-- =============================================================================
-- Migration 1: Extensions + shared helper functions
-- =============================================================================
-- gen_random_uuid() is built into Postgres 13+, but pgcrypto is enabled
-- explicitly so the rest of the schema never depends on the server default.

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- updated_at maintenance
-- Applied as a BEFORE UPDATE trigger to every table that has an updated_at
-- column. Keeps updated_at accurate regardless of the writer (API, worker,
-- SQL console).
-- -----------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

comment on function public.set_updated_at() is
  'BEFORE UPDATE trigger function: stamps updated_at = now() on every row update.';
