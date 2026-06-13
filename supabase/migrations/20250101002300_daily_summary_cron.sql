-- Pilot: schedule the daily WhatsApp summary via pg_cron + pg_net, calling
-- the `daily-summary` Edge Function. Mirrors the worker's DAILY_SUMMARY_CRON
-- repeatable job (spec 11, Phase 4) while the BullMQ worker remains primary.
--
-- Requires `app.settings.supabase_functions_url` and
-- `app.settings.cron_secret` to be configured (Project Settings > Database >
-- Custom config, or via `alter database ... set ...`).

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'daily-summary',
  '0 18 * * *', -- 18:00 UTC ~ 23:00 PKT
  $$
  select net.http_post(
    url := current_setting('app.settings.supabase_functions_url') || '/daily-summary',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || current_setting('app.settings.cron_secret')
    ),
    body := '{}'::jsonb
  );
  $$
);
