-- Seed data for local development (`supabase db reset` runs this after
-- migrations). Keep minimal: reference rows only, no fake customers/orders.

-- Default stock locations (spec 4.4).
insert into public.locations (name, is_default)
values
  ('Warehouse', true),
  ('Shop', false)
on conflict do nothing;
