-- Inbox sync: reusable always_live vs interval mode (inbox first; other sources later).

alter table public.automation_clock_settings
  add column if not exists inbox_sync_mode text not null default 'always_live'
    check (inbox_sync_mode in ('interval', 'always_live'));

comment on column public.automation_clock_settings.inbox_sync_mode is
  'How inbox catch-up runs: always_live = on message receive/send activity only; interval = cron from inbox_sync_minutes.';

comment on column public.automation_clock_settings.inbox_sync_minutes is
  'Inbox catch-up cadence when inbox_sync_mode = interval (ignored in always_live).';
