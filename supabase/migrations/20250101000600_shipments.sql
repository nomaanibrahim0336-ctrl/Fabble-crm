-- =============================================================================
-- Migration 7: Shipments / courier (spec 4.6)
-- =============================================================================

create table public.shipments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders (id),
  courier text not null check (courier in
    ('leopards', 'tcs', 'postex', 'trax', 'mnp', 'other')),
  cn_number text,                     -- consignment / tracking number
  label_url text,                     -- stored PDF in Supabase Storage
  cod_amount numeric(12,2),
  weight_grams int,
  pieces int not null default 1,
  status text,                        -- normalized: booked, picked, in_transit,
                                      -- out_for_delivery, delivered, failed_attempt,
                                      -- return_initiated, returned, lost
  status_raw text,                    -- courier's raw status string
  delivered_at timestamptz,
  returned_at timestamptz,
  cod_settled boolean not null default false,  -- courier paid us the COD cash
  cod_settled_at timestamptz,
  tracking_history jsonb not null default '[]',
  last_polled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.shipments is
  'One row per courier booking. status is the normalized enum; status_raw keeps the courier wording. cod_settled drives the COD reconciliation screen (spec 5.5).';
comment on column public.shipments.cod_amount is
  'Must equal orders.total at booking time — validated in the API before booking (spec 13.6).';

create index shipments_cn_number_idx on public.shipments (cn_number);
create index shipments_order_id_idx on public.shipments (order_id);
create index shipments_status_idx on public.shipments (status);
-- COD reconciliation working set: delivered & unsettled per courier.
create index shipments_cod_unsettled_idx on public.shipments (courier)
  where cod_settled = false and status = 'delivered';

create trigger trg_shipments_updated_at
  before update on public.shipments
  for each row execute function public.set_updated_at();

-- -----------------------------------------------------------------------------
-- COD settlement marking is owner/manager only (spec section 7), but the rest
-- of the shipment row is writable by agents (book courier). RLS is row-level,
-- not column-level, so this trigger enforces the column-level rule.
-- Service role / worker calls have auth.uid() = NULL and are exempt.
-- -----------------------------------------------------------------------------
create or replace function public.enforce_cod_settlement_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if (new.cod_settled is distinct from old.cod_settled
      or new.cod_settled_at is distinct from old.cod_settled_at)
     and auth.uid() is not null
     and not public.has_role(array['owner', 'manager'])
  then
    raise exception 'Only owner or manager can change COD settlement fields'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

comment on function public.enforce_cod_settlement_role() is
  'Column-level guard: cod_settled / cod_settled_at may only be changed by owner/manager (or service role).';

create trigger trg_shipments_cod_settlement_guard
  before update on public.shipments
  for each row execute function public.enforce_cod_settlement_role();

alter table public.shipments enable row level security;
