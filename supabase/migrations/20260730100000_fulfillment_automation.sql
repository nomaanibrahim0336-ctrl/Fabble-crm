-- Order Fulfillment Automation: a single dedicated workflow (separate from
-- the generic `automation_rules` engine) that walks an order through
-- WhatsApp-button-gated verification -> packing authorization -> courier
-- booking -> dispatch -> delivery tracking -> failed-delivery resolution.
--
-- `fulfillment_automation_settings` is a singleton config row (mirrors the
-- `app_settings.id = true` idiom already used for Branding) holding the
-- master on/off switch, one on/off toggle per stage, a standalone toggle for
-- the 24h/48h reminder + reconsideration logic, the default courier for
-- auto-booking, and the WhatsApp template name to use at each step (the
-- templates themselves — including their Yes/No or Confirm/Reject quick-reply
-- buttons — are created and approved in Meta Business Manager and referenced
-- here by name; this table does not author template content).
create table public.fulfillment_automation_settings (
  id boolean primary key default true,
  enabled boolean not null default false,
  stage_verification_enabled boolean not null default true,
  stage_packing_enabled boolean not null default true,
  stage_courier_booking_enabled boolean not null default true,
  stage_dispatch_enabled boolean not null default true,
  stage_delivery_tracking_enabled boolean not null default true,
  stage_failed_delivery_enabled boolean not null default true,
  reminders_enabled boolean not null default true,
  default_courier text not null default 'leopards',
  -- Auto-booking (Phase 5) has no human in the loop to type in a real parcel
  -- weight/piece count the way the manual "Book courier" form does, so these
  -- are the values submitted to the courier API when this workflow books.
  default_weight_grams integer not null default 500,
  default_pieces integer not null default 1,
  template_verification text,
  template_verification_reconsideration text,
  template_packing_auth text,
  template_packing_reconsideration text,
  template_dispatch text,
  template_out_for_delivery text,
  template_delivered text,
  template_failed_delivery text,
  template_failed_delivery_reconsideration text,
  template_not_interested text,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null,
  constraint fulfillment_automation_settings_singleton check (id)
);

insert into public.fulfillment_automation_settings (id) values (true);

create trigger trg_fulfillment_automation_settings_updated_at
  before update on public.fulfillment_automation_settings
  for each row execute function public.set_updated_at();

-- One row per order currently inside the workflow. `stage_status` drives the
-- "freeze in place" behavior: a stage/master toggle turned off mid-flight
-- simply stops the sweep from acting on rows in that stage — nothing here
-- auto-advances or auto-cancels on disable.
create table public.order_fulfillment_state (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  customer_id uuid references public.customers(id) on delete set null,
  stage text not null check (stage in (
    'verification', 'packing_authorization', 'courier_booking',
    'dispatch', 'delivery_tracking', 'failed_delivery_resolution', 'completed'
  )),
  -- `frozen` vs `blocked` is a deliberate split. `frozen` means a toggle (the
  -- master switch or this stage's own switch) is currently off, so the sweep
  -- resumes the row automatically the moment it is switched back on.
  -- `blocked` means the automation hit something it cannot resolve on its own
  -- (a missing template, an incomplete shipping address, a courier rejection)
  -- and needs a human -- the sweep must never auto-retry it, or a permanently
  -- bad address would re-hit the courier API on every pass forever.
  stage_status text not null check (stage_status in (
    'awaiting_reply', 'on_hold_reconsideration', 'confirmed',
    'not_interested', 'in_progress', 'completed', 'frozen', 'blocked'
  )),
  -- What the row was doing at the moment a toggle froze it, so resuming can
  -- restore that exact wait instead of re-entering the stage and re-sending a
  -- customer-facing message the customer already received.
  frozen_from_status text,
  awaiting_since timestamptz,
  reminder_24h_sent_at timestamptz,
  reminder_48h_sent_at timestamptz,
  reconsideration_sent_at timestamptz,
  last_inbound_payload text,
  last_shipment_status text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id)
);

create index order_fulfillment_state_customer_awaiting_idx
  on public.order_fulfillment_state (customer_id, awaiting_since desc)
  where stage_status in ('awaiting_reply', 'on_hold_reconsideration');

-- Predicate mirrors the sweep's own filter in
-- handlers/fulfillment-automation/state.ts (loadActiveFulfillmentStates)
-- exactly. `blocked`/`completed`/`not_interested` rows are deliberately
-- excluded: they need a human or are terminal, so the sweep never loads them
-- and they must not bloat this index. Ordered by `updated_at` (not
-- `awaiting_since`) to match the sweep's sort — longest-untouched rows come
-- first, so a freshly-frozen row sinks to the back and never starves the
-- unprocessed rows when a burst exceeds SWEEP_BATCH_LIMIT.
create index order_fulfillment_state_sweep_idx
  on public.order_fulfillment_state (stage_status, updated_at)
  where stage_status in ('awaiting_reply', 'on_hold_reconsideration', 'in_progress', 'frozen');

create index order_fulfillment_state_stage_idx
  on public.order_fulfillment_state (stage, stage_status);

create trigger trg_order_fulfillment_state_updated_at
  before update on public.order_fulfillment_state
  for each row execute function public.set_updated_at();

-- Append-only event log — the backbone of the unified "Automation Activity"
-- admin tab (queried alongside `automation_runs` for the generic engine).
create table public.order_fulfillment_events (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  stage text not null,
  event_type text not null,
  detail jsonb,
  created_at timestamptz not null default now()
);

create index order_fulfillment_events_order_idx
  on public.order_fulfillment_events (order_id, created_at desc);

create index order_fulfillment_events_created_idx
  on public.order_fulfillment_events (created_at desc);

alter table public.fulfillment_automation_settings enable row level security;
alter table public.order_fulfillment_state enable row level security;
alter table public.order_fulfillment_events enable row level security;

-- Settings: every active user can read (so the admin toggle page can render
-- current state to anyone with the Settings link); only owner/manager can
-- change it, matching the automation_rules write gate.
create policy "fulfillment_automation_settings_select_active" on public.fulfillment_automation_settings
  for select to authenticated
  using (public.is_active_user());

create policy "fulfillment_automation_settings_write_managers" on public.fulfillment_automation_settings
  for all to authenticated
  using (public.has_role(array['owner', 'manager']))
  with check (public.has_role(array['owner', 'manager']));

-- State + event log: readable by any active user (activity feed, order
-- drill-in); written only by the worker (service role bypasses RLS).
create policy "order_fulfillment_state_select_active" on public.order_fulfillment_state
  for select to authenticated
  using (public.is_active_user());

create policy "order_fulfillment_events_select_active" on public.order_fulfillment_events
  for select to authenticated
  using (public.is_active_user());

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.order_fulfillment_events;
  end if;
end $$;
