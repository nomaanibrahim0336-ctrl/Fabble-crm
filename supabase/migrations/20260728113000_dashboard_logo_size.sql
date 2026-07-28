-- Dashboard header: adjustable logo height (px) for centered brand block on home.

alter table public.app_settings
  add column if not exists dashboard_logo_size_px smallint not null default 64
    constraint app_settings_dashboard_logo_size_range check (dashboard_logo_size_px between 32 and 160);
