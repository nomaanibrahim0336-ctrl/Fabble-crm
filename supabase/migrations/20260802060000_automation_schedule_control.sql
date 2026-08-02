-- Automations Master Control: per-rule schedule + global Automation Clock.

-- ---------------------------------------------------------------------------
-- automation_rules — schedule / active-hours / notes
-- ---------------------------------------------------------------------------
alter table public.automation_rules
  add column if not exists schedule_mode text not null default 'event',
  add column if not exists schedule_time text,
  add column if not exists timezone text not null default 'Asia/Karachi',
  add column if not exists quiet_hours_start text,
  add column if not exists quiet_hours_end text,
  add column if not exists description text;

alter table public.automation_rules
  drop constraint if exists automation_rules_schedule_mode_check;

alter table public.automation_rules
  add constraint automation_rules_schedule_mode_check
  check (schedule_mode in ('event', 'hourly', 'daily'));

alter table public.automation_rules
  drop constraint if exists automation_rules_schedule_time_format;

alter table public.automation_rules
  add constraint automation_rules_schedule_time_format
  check (schedule_time is null or schedule_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

alter table public.automation_rules
  drop constraint if exists automation_rules_quiet_hours_start_format;

alter table public.automation_rules
  add constraint automation_rules_quiet_hours_start_format
  check (quiet_hours_start is null or quiet_hours_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

alter table public.automation_rules
  drop constraint if exists automation_rules_quiet_hours_end_format;

alter table public.automation_rules
  add constraint automation_rules_quiet_hours_end_format
  check (quiet_hours_end is null or quiet_hours_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

comment on column public.automation_rules.schedule_mode is
  'event = classic trigger enqueue; hourly/daily = fired by automation-schedule-tick.';
comment on column public.automation_rules.schedule_time is
  'HH:MM local. Daily uses full time; hourly uses the minute component.';
comment on column public.automation_rules.quiet_hours_start is
  'Active-hours window start (HH:MM local). Event fires outside [start,end) are skipped when both ends set.';
comment on column public.automation_rules.quiet_hours_end is
  'Active-hours window end (HH:MM local).';

create index if not exists automation_rules_schedule_active_idx
  on public.automation_rules (schedule_mode, is_active)
  where is_active = true and schedule_mode in ('hourly', 'daily');

-- ---------------------------------------------------------------------------
-- Idempotent record of hourly/daily schedule firings (rule + slot)
-- ---------------------------------------------------------------------------
create table if not exists public.automation_schedule_firings (
  id uuid primary key default gen_random_uuid(),
  rule_id uuid not null references public.automation_rules (id) on delete cascade,
  slot_key text not null,
  created_at timestamptz not null default now(),
  unique (rule_id, slot_key)
);

comment on table public.automation_schedule_firings is
  'Dedupes automation-schedule-tick firings per rule per local time slot.';

create index if not exists automation_schedule_firings_created_at_idx
  on public.automation_schedule_firings (created_at desc);

alter table public.automation_schedule_firings enable row level security;

drop policy if exists "automation_schedule_firings_select_active" on public.automation_schedule_firings;
create policy "automation_schedule_firings_select_active"
  on public.automation_schedule_firings
  for select
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_active = true));

-- service_role bypasses RLS for worker inserts

-- ---------------------------------------------------------------------------
-- Global Automation Clock singleton
-- ---------------------------------------------------------------------------
create table if not exists public.automation_clock_settings (
  id boolean primary key default true,
  no_confirmation_scan_minutes integer not null default 60
    check (no_confirmation_scan_minutes in (5, 10, 15, 30, 60)),
  abandoned_cart_scan_minutes integer not null default 30
    check (abandoned_cart_scan_minutes in (5, 10, 15, 30, 60)),
  fulfillment_sweep_minutes integer not null default 15
    check (fulfillment_sweep_minutes in (5, 10, 15, 30, 60)),
  stranded_webhook_sweep_minutes integer not null default 10
    check (stranded_webhook_sweep_minutes in (5, 10, 15, 30, 60)),
  daily_summary_time text not null default '17:00'
    check (daily_summary_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  daily_summary_timezone text not null default 'UTC',
  schedule_tick_enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null,
  constraint automation_clock_settings_singleton check (id)
);

insert into public.automation_clock_settings (id) values (true)
on conflict (id) do nothing;

drop trigger if exists trg_automation_clock_settings_updated_at on public.automation_clock_settings;
create trigger trg_automation_clock_settings_updated_at
  before update on public.automation_clock_settings
  for each row execute function public.set_updated_at();

comment on table public.automation_clock_settings is
  'Singleton: editable intervals for automation scanner jobs + schedule tick.';

alter table public.automation_clock_settings enable row level security;

drop policy if exists "automation_clock_settings_select_active" on public.automation_clock_settings;
create policy "automation_clock_settings_select_active"
  on public.automation_clock_settings
  for select
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.is_active = true));

drop policy if exists "automation_clock_settings_write_managers" on public.automation_clock_settings;
create policy "automation_clock_settings_write_managers"
  on public.automation_clock_settings
  for update
  using (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_active = true and p.role in ('owner', 'manager')
  ))
  with check (exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.is_active = true and p.role in ('owner', 'manager')
  ));
