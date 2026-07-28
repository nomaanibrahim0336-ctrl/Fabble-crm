-- =============================================================================
-- Courier document batches: history of generated load sheets (pickup performas)
-- so ops can re-open past manifests without regenerating against the courier.
-- Airway bills (flyer stickers) are still fetched on demand via courier APIs;
-- this table records the batch performa / load-sheet side only.
-- =============================================================================

create table public.courier_load_sheets (
  id uuid primary key default gen_random_uuid(),
  courier text not null check (courier in ('leopards', 'postex')),
  external_id text,
  cn_numbers text[] not null,
  shipment_count integer not null check (shipment_count > 0),
  total_cod numeric(12, 2) not null default 0,
  rider_name text,
  rider_code text,
  pickup_address text,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

comment on table public.courier_load_sheets is
  'History of courier load sheets (batch pickup performas). Leopards stores external_id = load_sheet_id for PDF re-download; PostEx has no sheet id so PDF must be regenerated from cn_numbers.';

comment on column public.courier_load_sheets.external_id is
  'Leopards load_sheet_id for downloadLoadSheet. NULL for PostEx (no durable sheet id).';

create index courier_load_sheets_created_at_idx
  on public.courier_load_sheets (created_at desc);

create index courier_load_sheets_courier_idx
  on public.courier_load_sheets (courier, created_at desc);

alter table public.courier_load_sheets enable row level security;

create policy "courier_load_sheets_select_active" on public.courier_load_sheets
  for select to authenticated
  using (public.is_active_user());

create policy "courier_load_sheets_insert_ops" on public.courier_load_sheets
  for insert to authenticated
  with check (public.has_role(array['owner', 'manager', 'agent']));
