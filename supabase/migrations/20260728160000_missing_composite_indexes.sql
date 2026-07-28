-- =============================================================================
-- Migration: missing composite/lookup indexes flagged by the foundation
-- hardening audit and not yet shipped.
--
-- Checked against the live schema before writing this (pg_indexes +
-- information_schema.columns), not assumed:
--   - conversations(status, last_message_at desc) already exists as
--     conversations_inbox_list_idx -- the "conversations(last_message_at)
--     for the default inbox list" finding is already fixed, not included
--     here.
--   - wa_templates.meta_template_id has zero duplicate non-null values
--     today, so a unique partial index is safe to add outright rather than
--     a plain index -- this also closes the audit's secondary note ("also
--     converts the find-then-update into an upsert-ready shape"), though
--     the sync/webhook call sites still do find-then-update in application
--     code; switching them to a real ON CONFLICT upsert is a separate,
--     larger change against apps/web/src/app/api/wa-templates/sync/route.ts
--     and apps/worker/src/handlers/whatsapp/index.ts, not bundled here.
-- =============================================================================

-- wa_templates: matched by meta_template_id on every sync + status webhook,
-- with no index at all (only name/status/pkey exist) -- full seq scan per
-- lookup. Unique because it's genuinely a 1:1 external identifier.
create unique index if not exists wa_templates_meta_template_id_uniq
  on public.wa_templates (meta_template_id)
  where meta_template_id is not null;

-- shipments: the Courier module's default list/filter view sorts by
-- created_at within a status filter; the only existing composite touching
-- created_at is the partial shipments_pending_pickup_idx (courier, status,
-- created_at) WHERE loadsheet_generated_at IS NULL, which the planner can't
-- use for a general status-filtered, non-partial query.
create index if not exists shipments_status_created_at_idx
  on public.shipments (status, created_at desc);

-- shipments: courier-scoped status views (e.g. "Leopards in-transit") --
-- previously only single-column shipments_status_idx and the courier-only
-- predicate inside shipments_cod_unsettled_idx.
create index if not exists shipments_courier_status_idx
  on public.shipments (courier, status);

-- orders: status-filtered list/kanban views sort by created_at; separately,
-- runBookingReconciliation and the courier-tracking-poll sweep both filter
-- on status with an updated_at cutoff, and updated_at has no index at all
-- today (not even single-column).
create index if not exists orders_status_created_at_idx
  on public.orders (status, created_at desc);

create index if not exists orders_status_updated_at_idx
  on public.orders (status, updated_at desc);

-- audit_log: System Health / activity views filter by action within a time
-- range; existing indexes cover (entity_type, entity_id), user_id, and a
-- bare created_at, but not action.
create index if not exists audit_log_action_created_at_idx
  on public.audit_log (action, created_at desc);
