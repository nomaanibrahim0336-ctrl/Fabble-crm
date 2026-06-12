-- =============================================================================
-- Migration 19: Canned responses library (spec 6.5)
-- =============================================================================

create table public.canned_responses (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text not null,
  language text not null default 'en' check (language in ('en', 'ur')),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.canned_responses is
  'Shared Roman Urdu / English canned-response library used by the inbox composer (spec 6.5).';

create index canned_responses_language_idx on public.canned_responses (language);

create trigger trg_canned_responses_updated_at
  before update on public.canned_responses
  for each row execute function public.set_updated_at();

alter table public.canned_responses enable row level security;

create policy "canned_responses_select_active" on public.canned_responses
  for select to authenticated
  using (public.is_active_user());

create policy "canned_responses_write_ops" on public.canned_responses
  for all to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));
