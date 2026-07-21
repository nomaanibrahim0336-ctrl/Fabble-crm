-- =============================================================================
-- Migration 34: shipments.loadsheet_generated_at — tracks which shipments
-- have already been bundled into a printed courier load sheet.
--
-- The "Find shipments by date range" panel on the Load Sheets tab (Courier
-- module) queries booked-but-not-picked shipments to build a new batch.
-- Without this column, a CN that had already been put on a load sheet kept
-- reappearing in every later search over the same date range, since nothing
-- recorded that it had already been bundled. Stamped by
-- POST /api/courier/loadsheet on a successful generation; the search
-- excludes any shipment where it's already set.
-- =============================================================================

alter table public.shipments
  add column loadsheet_generated_at timestamptz;

comment on column public.shipments.loadsheet_generated_at is
  'Set when this shipment was last included in a successfully generated courier load sheet (spec 6.7). NULL means never bundled, or bundled again is intentional (not currently supported — re-bundling requires clearing this manually).';
