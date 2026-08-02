-- Automation Clock: editable sync intervals for Courier / Inbox / Meta / Shopify.

alter table public.automation_clock_settings
  add column if not exists courier_poll_minutes integer not null default 180
    check (courier_poll_minutes in (15, 30, 60, 180, 360, 720, 1440)),
  add column if not exists meta_insights_minutes integer not null default 180
    check (meta_insights_minutes in (15, 30, 60, 180, 360, 720, 1440)),
  add column if not exists shopify_reconcile_time text not null default '02:00'
    check (shopify_reconcile_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  add column if not exists shopify_reconcile_timezone text not null default 'UTC',
  add column if not exists inbox_sync_minutes integer not null default 15
    check (inbox_sync_minutes in (15, 30, 60, 180, 360, 720, 1440));

comment on column public.automation_clock_settings.courier_poll_minutes is
  'How often courier tracking poll runs (PostEx/Leopards active fallback).';
comment on column public.automation_clock_settings.meta_insights_minutes is
  'How often Meta Ads insights-sync is scanned for connected accounts.';
comment on column public.automation_clock_settings.shopify_reconcile_time is
  'Local HH:MM for nightly Shopify reconcile-scan.';
comment on column public.automation_clock_settings.shopify_reconcile_timezone is
  'IANA timezone for shopify_reconcile_time.';
comment on column public.automation_clock_settings.inbox_sync_minutes is
  'How often inbox (WhatsApp/ManyChat) stranded webhook catch-up runs.';

comment on table public.automation_clock_settings is
  'Singleton: editable intervals for automation scanners + data sync jobs + schedule tick.';
