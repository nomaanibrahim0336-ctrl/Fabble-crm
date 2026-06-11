-- =============================================================================
-- Migration 11: Row Level Security policies for all tables
-- =============================================================================
-- Implements the spec section 7 capability matrix:
--
--   Capability                          owner  manager  agent  viewer
--   View dashboard/orders                 x      x        x      x
--   Confirm/edit orders, book courier     x      x        x
--   Inbox send                            x      x        x
--   Inventory adjust                      x      x
--   Meta Ads write (pause/budget)         x      x
--   Automations edit                      x      x
--   Integrations connect/disconnect       x
--   COD settlement marking                x      x
--   Team management                       x
--
-- Conventions:
-- * Reads ("View dashboard/orders") are granted to every ACTIVE profile via
--   public.is_active_user(); a deactivated profile loses all access at once.
-- * Writes check public.has_role(...) (SECURITY DEFINER lookup of
--   profiles.role — no recursive RLS).
-- * The worker uses the service-role key, which bypasses RLS entirely, so
--   webhook/sync/automation writes need no policies here.
-- * Tables with NO write policy for a verb (e.g. updates on audit_log) deny
--   that verb to all end users by default — that is intentional.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- profiles — team management is owner-only (spec 7).
-- Deactivated users can still read their own row (so the UI can explain why
-- they are locked out); everything else requires an active profile.
-- -----------------------------------------------------------------------------
create policy "profiles_select_active_or_self" on public.profiles
  for select to authenticated
  using (public.is_active_user() or id = auth.uid());

create policy "profiles_insert_owner" on public.profiles
  for insert to authenticated
  with check (public.has_role(array['owner']));

create policy "profiles_update_owner" on public.profiles
  for update to authenticated
  using (public.has_role(array['owner']))
  with check (public.has_role(array['owner']));

create policy "profiles_delete_owner" on public.profiles
  for delete to authenticated
  using (public.has_role(array['owner']));

-- -----------------------------------------------------------------------------
-- audit_log — append-only. Any active user (or the system acting as them) may
-- insert their own entries; only owner/manager may read. No update/delete.
-- -----------------------------------------------------------------------------
create policy "audit_log_select_managers" on public.audit_log
  for select to authenticated
  using (public.has_role(array['owner', 'manager']));

create policy "audit_log_insert_active" on public.audit_log
  for insert to authenticated
  with check (
    public.is_active_user()
    and (user_id is null or user_id = auth.uid())
  );

-- -----------------------------------------------------------------------------
-- integrations — credential vault. Whole table is owner-only: even though
-- credentials_encrypted is ciphertext, non-owners get nothing.
-- (Refinement later: a status-only view for managers on the Settings page.)
-- -----------------------------------------------------------------------------
create policy "integrations_select_owner" on public.integrations
  for select to authenticated
  using (public.has_role(array['owner']));

create policy "integrations_insert_owner" on public.integrations
  for insert to authenticated
  with check (public.has_role(array['owner']));

create policy "integrations_update_owner" on public.integrations
  for update to authenticated
  using (public.has_role(array['owner']))
  with check (public.has_role(array['owner']));

create policy "integrations_delete_owner" on public.integrations
  for delete to authenticated
  using (public.has_role(array['owner']));

-- -----------------------------------------------------------------------------
-- webhook_events — written only by the worker (service role). Owner/manager
-- may read for the System Health / debugging screens.
-- -----------------------------------------------------------------------------
create policy "webhook_events_select_managers" on public.webhook_events
  for select to authenticated
  using (public.has_role(array['owner', 'manager']));

-- -----------------------------------------------------------------------------
-- customers — CRM is operational data: everyone reads, agents and up create
-- and edit (DM orders require creating customers), managers and up delete.
-- -----------------------------------------------------------------------------
create policy "customers_select_active" on public.customers
  for select to authenticated
  using (public.is_active_user());

create policy "customers_insert_ops" on public.customers
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "customers_update_ops" on public.customers
  for update to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "customers_delete_managers" on public.customers
  for delete to authenticated
  using (public.has_role(array['owner', 'manager']));

-- -----------------------------------------------------------------------------
-- Catalog (products / variants / locations) — synced from Shopify by the
-- worker; manual catalog edits are manager-level.
-- -----------------------------------------------------------------------------
create policy "products_select_active" on public.products
  for select to authenticated
  using (public.is_active_user());

create policy "products_write_managers" on public.products
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "variants_select_active" on public.variants
  for select to authenticated
  using (public.is_active_user());

create policy "variants_write_managers" on public.variants
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "locations_select_active" on public.locations
  for select to authenticated
  using (public.is_active_user());

create policy "locations_write_managers" on public.locations
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

-- -----------------------------------------------------------------------------
-- Inventory — "Inventory adjust" is owner/manager (spec 7). Movements ledger
-- is append-only: insert by owner/manager, never updated or deleted.
-- -----------------------------------------------------------------------------
create policy "inventory_levels_select_active" on public.inventory_levels
  for select to authenticated
  using (public.is_active_user());

create policy "inventory_levels_write_managers" on public.inventory_levels
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "inventory_movements_select_active" on public.inventory_movements
  for select to authenticated
  using (public.is_active_user());

create policy "inventory_movements_insert_managers" on public.inventory_movements
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager']));

-- -----------------------------------------------------------------------------
-- Orders — "Confirm/edit orders, book courier" includes agents (spec 7).
-- Hard deletes are owner-only (cancellation is a status change, not a delete).
-- order_timeline is append-only.
-- -----------------------------------------------------------------------------
create policy "orders_select_active" on public.orders
  for select to authenticated
  using (public.is_active_user());

create policy "orders_insert_ops" on public.orders
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "orders_update_ops" on public.orders
  for update to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "orders_delete_owner" on public.orders
  for delete to authenticated
  using (public.has_role(array['owner']));

create policy "order_items_select_active" on public.order_items
  for select to authenticated
  using (public.is_active_user());

create policy "order_items_write_ops" on public.order_items
  for all to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "order_timeline_select_active" on public.order_timeline
  for select to authenticated
  using (public.is_active_user());

create policy "order_timeline_insert_ops" on public.order_timeline
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

-- -----------------------------------------------------------------------------
-- Shipments — booking is agent-level; cod_settled/cod_settled_at changes are
-- restricted to owner/manager by the trg_shipments_cod_settlement_guard
-- trigger (RLS cannot express column-level rules).
-- -----------------------------------------------------------------------------
create policy "shipments_select_active" on public.shipments
  for select to authenticated
  using (public.is_active_user());

create policy "shipments_insert_ops" on public.shipments
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "shipments_update_ops" on public.shipments
  for update to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "shipments_delete_owner" on public.shipments
  for delete to authenticated
  using (public.has_role(array['owner']));

-- -----------------------------------------------------------------------------
-- Inbox — "Inbox send" includes agents (spec 7). Conversation metadata
-- (assignment, status, unread) is agent-writable; message status receipts are
-- written by the worker.
-- -----------------------------------------------------------------------------
create policy "conversations_select_active" on public.conversations
  for select to authenticated
  using (public.is_active_user());

create policy "conversations_insert_ops" on public.conversations
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "conversations_update_ops" on public.conversations
  for update to authenticated
  using (public.has_role(array['owner', 'manager', 'agent']))
  with check (public.has_role(array['owner', 'manager', 'agent']));

create policy "messages_select_active" on public.messages
  for select to authenticated
  using (public.is_active_user());

create policy "messages_insert_ops" on public.messages
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));

-- -----------------------------------------------------------------------------
-- Marketing — "Meta Ads write (pause/budget)" is owner/manager (spec 7).
-- ad_insights_daily is worker-written only: read-only for all end users.
-- -----------------------------------------------------------------------------
create policy "ad_accounts_select_active" on public.ad_accounts
  for select to authenticated
  using (public.is_active_user());

create policy "ad_accounts_write_managers" on public.ad_accounts
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "campaigns_select_active" on public.campaigns
  for select to authenticated
  using (public.is_active_user());

create policy "campaigns_write_managers" on public.campaigns
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "ad_insights_daily_select_active" on public.ad_insights_daily
  for select to authenticated
  using (public.is_active_user());

create policy "manychat_flows_select_active" on public.manychat_flows
  for select to authenticated
  using (public.is_active_user());

create policy "manychat_flows_write_managers" on public.manychat_flows
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "wa_templates_select_active" on public.wa_templates
  for select to authenticated
  using (public.is_active_user());

create policy "wa_templates_write_managers" on public.wa_templates
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

-- -----------------------------------------------------------------------------
-- Automations — "Automations edit" is owner/manager (spec 7). Run log is
-- readable by everyone (rule debugging) and written only by the worker.
-- -----------------------------------------------------------------------------
create policy "automation_rules_select_active" on public.automation_rules
  for select to authenticated
  using (public.is_active_user());

create policy "automation_rules_write_managers" on public.automation_rules
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

create policy "automation_runs_select_active" on public.automation_runs
  for select to authenticated
  using (public.is_active_user());

-- -----------------------------------------------------------------------------
-- Realtime: the UI subscribes to live changes on the inbox and orders
-- (spec 6.5 / 3). Guarded so the migration also applies on plain Postgres.
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime
      add table public.orders, public.conversations, public.messages;
  end if;
end;
$$;
