-- =============================================================================
-- Migration 35: data-integrity/index fixes found by this session's
-- foundation audit.
--
-- 1. shipments.cn_number had no uniqueness guarantee, but
--    /api/courier/advice/route.ts queries it with `.eq("cn_number",
--    ...).maybeSingle()` (no courier scoping) -- a real duplicate would
--    throw there. A partial unique index (NULLs excluded, since a
--    shipment can be created before a CN is assigned) enforces what the
--    application code already assumes. If this fails to apply because
--    real duplicate cn_number rows already exist, that is itself a real
--    data-quality issue to investigate before retrying -- do not relax
--    this to work around it.
-- 2. shipments.status had no CHECK constraint, unlike every other status
--    column in the schema (orders.status, customers.cod_risk_score,
--    conversations.status, ...), despite backing a partial index
--    (shipments_cod_pending_idx) and exact-match automation logic.
-- 3. customers.city is searched via leading-wildcard ILIKE (the customers
--    list `q` filter) but only had a plain btree index -- its siblings
--    (full_name, phone) already got GIN trigram indexes in migration 29
--    specifically to make that scan pattern index-backed; city was missed.
-- 4. The Load Sheets "pending pickup" query
--    (courier + status='booked' + loadsheet_generated_at IS NULL +
--    created_at range, see /api/courier/pending-pickup/route.ts) had no
--    supporting index even though loadsheet_generated_at was added in the
--    previous migration specifically for this query.
-- 5. customers.cod_risk_score is filtered by the customers list `risk`
--    query param with no index at all.
-- =============================================================================

-- 1. cn_number uniqueness (partial: a shipment may exist briefly before a
-- CN is assigned, and NULLs are excluded rather than relying on Postgres's
-- default "multiple NULLs are distinct" behavior, so the intent is explicit).
create unique index if not exists shipments_cn_number_unique_idx
  on public.shipments (cn_number)
  where cn_number is not null;

-- 2. shipments.status CHECK constraint, mirroring SHIPMENT_STATUSES in
-- packages/shared/src/shipments.ts exactly. NULL remains allowed (CHECK
-- constraints don't apply to NULL) for a shipment row before its first
-- status is set.
alter table public.shipments
  add constraint shipments_status_check
  check (status is null or status in (
    'booked', 'picked', 'in_transit', 'out_for_delivery', 'delivered',
    'failed_attempt', 'return_initiated', 'returned', 'lost', 'cancelled'
  ));

-- 3. customers.city trigram index, matching the pattern already applied to
-- full_name/phone in migration 29.
create index if not exists customers_city_trgm
  on public.customers using gin (city gin_trgm_ops);

-- 4. Composite partial index for the load-sheet "pending pickup" query --
-- partial on loadsheet_generated_at IS NULL since that's the query's most
-- selective filter (once a shipment is bundled, it's excluded from every
-- future search over any date range).
create index if not exists shipments_pending_pickup_idx
  on public.shipments (courier, status, created_at)
  where loadsheet_generated_at is null;

-- 5. customers.cod_risk_score index for the customers list `risk` filter.
create index if not exists customers_cod_risk_score_idx
  on public.customers (cod_risk_score);
