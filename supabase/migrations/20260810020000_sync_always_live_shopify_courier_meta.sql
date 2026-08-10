-- Extend always-live sync modes to courier + Shopify; Meta insights → twice-daily times.

alter table public.automation_clock_settings
  add column if not exists courier_sync_mode text not null default 'always_live'
    check (courier_sync_mode in ('interval', 'always_live')),
  add column if not exists shopify_sync_mode text not null default 'always_live'
    check (shopify_sync_mode in ('interval', 'always_live')),
  add column if not exists meta_insights_time_1 text not null default '09:00'
    check (meta_insights_time_1 ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  add column if not exists meta_insights_time_2 text not null default '21:00'
    check (meta_insights_time_2 ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  add column if not exists meta_insights_timezone text not null default 'UTC';

comment on column public.automation_clock_settings.courier_sync_mode is
  'Courier poll mode: always_live = on book/webhook activity; interval = courier_poll_minutes cron.';
comment on column public.automation_clock_settings.shopify_sync_mode is
  'Shopify catch-up mode: always_live = on webhook activity; interval = nightly shopify_reconcile_time.';
comment on column public.automation_clock_settings.meta_insights_time_1 is
  'First daily Meta Ads insights pull (local HH:MM).';
comment on column public.automation_clock_settings.meta_insights_time_2 is
  'Second daily Meta Ads insights pull (local HH:MM).';
comment on column public.automation_clock_settings.meta_insights_timezone is
  'IANA timezone for meta_insights_time_1/2.';
comment on column public.automation_clock_settings.meta_insights_minutes is
  'Deprecated interval cadence; Meta insights now use meta_insights_time_1/2 twice daily.';
