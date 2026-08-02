-- Live Inventory Management: 3-pool stock tracking (Warehouse / In-Transit /
-- Return) layered on top of the existing `inventory_levels` (available,
-- committed) and `inventory_movements` tables.
--
-- Pools, per (variant_id, location_id):
--   available     — Warehouse: physical stock on hand, ready to sell (existing column)
--   in_transit_qty — Courier: handed over, not yet delivered or returned
--   return_qty     — Return: picked up from customer, pending QC/restock
--   (delivered stock is not stored anywhere — it permanently leaves the system)
--
-- `committed` (soft reservation against `available` created at order-confirm
-- time) is UNCHANGED by this migration and continues to work exactly as
-- before. The 3-pool layer tracks physical location instead of sales holds.
--
-- Four actions move stock between exactly two pools each (spec section 2):
--   handover        : available -qty, in_transit_qty +qty
--   delivery         : in_transit_qty -qty                      (final; nothing gains)
--   return_initiate  : in_transit_qty -qty, return_qty +qty
--   return_restock   : return_qty -qty, available +qty

alter table public.inventory_levels
  add column if not exists in_transit_qty int not null default 0,
  add column if not exists return_qty int not null default 0;

alter table public.inventory_levels drop constraint if exists inventory_levels_in_transit_qty_check;
alter table public.inventory_levels
  add constraint inventory_levels_in_transit_qty_check check (in_transit_qty >= 0);

alter table public.inventory_levels drop constraint if exists inventory_levels_return_qty_check;
alter table public.inventory_levels
  add constraint inventory_levels_return_qty_check check (return_qty >= 0);

comment on column public.inventory_levels.in_transit_qty is
  'Units handed over to a courier, not yet delivered or returned (Live Inventory "Courier" pool).';
comment on column public.inventory_levels.return_qty is
  'Units picked up from a customer, pending QC/restock (Live Inventory "Return" pool).';

-- ─── Transaction log (spec section 4.1) ──────────────────────────────────────
create table if not exists public.inventory_pool_transactions (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.variants (id) on delete cascade,
  location_id uuid not null references public.locations (id) on delete cascade,
  action text not null check (action in ('handover', 'delivery', 'return_initiate', 'return_restock')),
  from_pool text not null check (from_pool in ('warehouse', 'courier', 'return')),
  to_pool text not null check (to_pool in ('warehouse', 'courier', 'return', 'delivered')),
  quantity int not null check (quantity > 0),
  prev_available int not null,
  prev_in_transit int not null,
  prev_return int not null,
  new_available int not null,
  new_in_transit int not null,
  new_return int not null,
  reference_type text,
  reference_id uuid,
  reference_label text not null,
  notes text,
  performed_by uuid references public.profiles (id) on delete set null,
  performed_at timestamptz not null default now()
);

comment on table public.inventory_pool_transactions is
  'Append-only audit log of every Live Inventory pool movement (handover/delivery/return_initiate/return_restock).';

create index if not exists inventory_pool_transactions_variant_idx
  on public.inventory_pool_transactions (variant_id, performed_at desc);
create index if not exists inventory_pool_transactions_reference_idx
  on public.inventory_pool_transactions (reference_type, reference_id);
create index if not exists inventory_pool_transactions_action_idx
  on public.inventory_pool_transactions (action, performed_at desc);

alter table public.inventory_pool_transactions enable row level security;

create policy "inventory_pool_transactions_select_active" on public.inventory_pool_transactions
  for select to authenticated
  using (public.is_active_user());

-- ─── RPC: apply_inventory_pool_action ────────────────────────────────────────
-- Atomically moves `p_quantity` units between two pools for one
-- (variant, location), enforcing the spec 5.1 non-negative-stock rules, and
-- appends the audit row. Service-role only (called from the web API after
-- its own requireRole() check, and from the worker's courier handlers) —
-- mirrors the accounting module's apply_sampling_cost() lockdown pattern
-- rather than self-guarding with has_role(), since automated courier
-- webhooks must be able to call it without a signed-in user.
create or replace function public.apply_inventory_pool_action(
  p_variant_id      uuid,
  p_location_id     uuid,
  p_action          text,
  p_quantity        int,
  p_reference_type  text,
  p_reference_id    uuid,
  p_reference_label text,
  p_user_id         uuid default null,
  p_notes           text default null
) returns public.inventory_levels
language plpgsql security definer set search_path = public as $$
declare
  v_level public.inventory_levels;
  v_from_pool text;
  v_to_pool text;
  v_prev_available int;
  v_prev_in_transit int;
  v_prev_return int;
  v_new_available int;
  v_new_in_transit int;
  v_new_return int;
begin
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Quantity must be greater than 0.' using errcode = '23514';
  end if;
  if p_reference_label is null or btrim(p_reference_label) = '' then
    raise exception 'A reference (order or return ID) is required for every inventory transaction.' using errcode = '23514';
  end if;
  if p_action not in ('handover', 'delivery', 'return_initiate', 'return_restock') then
    raise exception 'Invalid action %.', p_action using errcode = '22023';
  end if;

  insert into public.inventory_levels (variant_id, location_id, available, committed, in_transit_qty, return_qty)
  values (p_variant_id, p_location_id, 0, 0, 0, 0)
  on conflict (variant_id, location_id) do nothing;

  select * into v_level
    from public.inventory_levels
   where variant_id = p_variant_id and location_id = p_location_id
   for update;

  v_prev_available := v_level.available;
  v_prev_in_transit := v_level.in_transit_qty;
  v_prev_return := v_level.return_qty;

  if p_action = 'handover' then
    if v_level.available < p_quantity then
      raise exception 'Insufficient warehouse stock. You have % units in warehouse. You are trying to handover % units. Please enter a quantity between 1 and %.',
        v_level.available, p_quantity, v_level.available using errcode = '23514';
    end if;
    v_from_pool := 'warehouse';
    v_to_pool := 'courier';
    v_new_available := v_level.available - p_quantity;
    v_new_in_transit := v_level.in_transit_qty + p_quantity;
    v_new_return := v_level.return_qty;

  elsif p_action = 'delivery' then
    if v_level.in_transit_qty < p_quantity then
      raise exception 'Insufficient in-transit stock. You have % units in transit. You are trying to deliver % units. Please enter a quantity between 1 and %.',
        v_level.in_transit_qty, p_quantity, v_level.in_transit_qty using errcode = '23514';
    end if;
    v_from_pool := 'courier';
    v_to_pool := 'delivered';
    v_new_available := v_level.available;
    v_new_in_transit := v_level.in_transit_qty - p_quantity;
    v_new_return := v_level.return_qty;

  elsif p_action = 'return_initiate' then
    if v_level.in_transit_qty < p_quantity then
      raise exception 'Insufficient in-transit stock for return. You have % units in transit. You are trying to return % units. Please enter a quantity between 1 and %.',
        v_level.in_transit_qty, p_quantity, v_level.in_transit_qty using errcode = '23514';
    end if;
    v_from_pool := 'courier';
    v_to_pool := 'return';
    v_new_available := v_level.available;
    v_new_in_transit := v_level.in_transit_qty - p_quantity;
    v_new_return := v_level.return_qty + p_quantity;

  else -- return_restock
    if v_level.return_qty < p_quantity then
      raise exception 'Insufficient return stock. You have % units in return. You are trying to restock % units. Please enter a quantity between 1 and %.',
        v_level.return_qty, p_quantity, v_level.return_qty using errcode = '23514';
    end if;
    v_from_pool := 'return';
    v_to_pool := 'warehouse';
    v_new_available := v_level.available + p_quantity;
    v_new_in_transit := v_level.in_transit_qty;
    v_new_return := v_level.return_qty - p_quantity;
  end if;

  update public.inventory_levels
     set available = v_new_available,
         in_transit_qty = v_new_in_transit,
         return_qty = v_new_return
   where variant_id = p_variant_id and location_id = p_location_id
   returning * into v_level;

  insert into public.inventory_pool_transactions (
    variant_id, location_id, action, from_pool, to_pool, quantity,
    prev_available, prev_in_transit, prev_return,
    new_available, new_in_transit, new_return,
    reference_type, reference_id, reference_label, notes, performed_by
  ) values (
    p_variant_id, p_location_id, p_action, v_from_pool, v_to_pool, p_quantity,
    v_prev_available, v_prev_in_transit, v_prev_return,
    v_level.available, v_level.in_transit_qty, v_level.return_qty,
    p_reference_type, p_reference_id, p_reference_label, p_notes, p_user_id
  );

  return v_level;
end;
$$;

comment on function public.apply_inventory_pool_action(uuid, uuid, text, int, text, uuid, text, uuid, text) is
  'Atomically moves stock between the Warehouse/Courier/Return pools for one variant+location and logs the transaction. Service-role only.';

alter function public.apply_inventory_pool_action(uuid, uuid, text, int, text, uuid, text, uuid, text) set search_path = public;

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'apply_inventory_pool_action(uuid, uuid, text, int, text, uuid, text, uuid, text)'
  ]
  loop
    execute format('revoke execute on function public.%s from public', fn);
    execute format('revoke execute on function public.%s from anon', fn);
    execute format('revoke execute on function public.%s from authenticated', fn);
    execute format('grant execute on function public.%s to service_role', fn);
  end loop;
end
$$;
