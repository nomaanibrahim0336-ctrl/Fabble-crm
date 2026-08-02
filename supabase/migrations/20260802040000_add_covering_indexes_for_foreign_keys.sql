-- Performance (Phase 7 of the pending-work audit): add covering indexes for
-- the 12 foreign keys flagged by the live Supabase performance advisor
-- (lint 0001_unindexed_foreign_keys). An FK without a covering index forces a
-- sequential scan of the child table whenever the parent row is updated or
-- deleted (Postgres must check for referencing rows), and makes joins/filters
-- on the FK column slower. At the current low row counts these are cheap
-- no-ops, but adding them now keeps `created_by`/`updated_by` audit joins and
-- the real relational FKs (integration_id, product_id, location_id,
-- connected_by) fast as data grows.
--
-- Plain CREATE INDEX (not CONCURRENTLY) is fine here: every target table is
-- tiny today, so each build is effectively instant, and CONCURRENTLY cannot
-- run inside the migration's transaction. IF NOT EXISTS keeps this
-- idempotent/re-runnable.

create index if not exists ad_accounts_integration_id_idx
  on public.ad_accounts (integration_id);

create index if not exists app_settings_updated_by_idx
  on public.app_settings (updated_by);

create index if not exists canned_responses_created_by_idx
  on public.canned_responses (created_by);

create index if not exists courier_load_sheets_created_by_idx
  on public.courier_load_sheets (created_by);

create index if not exists expenses_created_by_idx
  on public.expenses (created_by);

create index if not exists expenses_product_id_idx
  on public.expenses (product_id);

create index if not exists failed_delivery_costs_created_by_idx
  on public.failed_delivery_costs (created_by);

create index if not exists fulfillment_automation_settings_updated_by_idx
  on public.fulfillment_automation_settings (updated_by);

create index if not exists integrations_connected_by_idx
  on public.integrations (connected_by);

create index if not exists inventory_movements_location_id_idx
  on public.inventory_movements (location_id);

create index if not exists marketing_spend_created_by_idx
  on public.marketing_spend (created_by);

create index if not exists worker_settings_updated_by_idx
  on public.worker_settings (updated_by);
