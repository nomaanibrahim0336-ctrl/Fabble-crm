-- =============================================================================
-- Migration 24: Dashboard background theme (image + fade/opacity)
-- =============================================================================
-- Extends the singleton app_settings row (see migration 23) with an optional
-- background image shown behind the dashboard content, plus an opacity
-- (0-100, "fade") control. Reuses the existing public `branding` bucket and
-- owner-only write policies — no new storage policies are needed.

alter table public.app_settings
  add column if not exists background_image_url text,
  add column if not exists background_opacity smallint not null default 12
    constraint app_settings_background_opacity_range check (background_opacity between 0 and 100);
