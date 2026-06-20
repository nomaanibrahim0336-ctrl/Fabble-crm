-- =============================================================================
-- Migration 23: App branding settings (name, tagline, logo) — singleton row
-- =============================================================================
-- White-label settings shown in the sidebar, mobile header, login screen and
-- the browser tab title. Single-tenant CRM, so a one-row table (id = true)
-- is sufficient. Branding is non-sensitive and must render on the
-- unauthenticated login page, so SELECT is granted to anon as well; only the
-- owner may UPDATE it (through Settings → Branding).

create table if not exists public.app_settings (
  id boolean primary key default true,
  app_name text not null default 'Fabble CRM',
  app_tagline text not null default 'Ecommerce Operations Hub',
  logo_url text,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  constraint app_settings_singleton check (id)
);

-- Seed the single row.
insert into public.app_settings (id) values (true) on conflict (id) do nothing;

alter table public.app_settings enable row level security;

-- Public read (the login page is unauthenticated); owner-only writes.
create policy "app_settings_select_all" on public.app_settings
  for select to anon, authenticated
  using (true);

create policy "app_settings_update_owner" on public.app_settings
  for update to authenticated
  using (public.has_role(array['owner']))
  with check (public.has_role(array['owner']));

-- -----------------------------------------------------------------------------
-- Public storage bucket for the brand logo. Public so the login page can load
-- it without a session; uploads happen server-side via the service-role key.
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('branding', 'branding', true)
on conflict (id) do nothing;

-- Owner may manage objects in the branding bucket. (Service-role uploads from
-- the API bypass RLS, but these keep user-session writes correct too; public
-- read is implicit for a public bucket.)
create policy "branding_owner_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'branding' and public.has_role(array['owner']));

create policy "branding_owner_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'branding' and public.has_role(array['owner']))
  with check (bucket_id = 'branding' and public.has_role(array['owner']));

create policy "branding_owner_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'branding' and public.has_role(array['owner']));
