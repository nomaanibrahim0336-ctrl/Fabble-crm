-- =============================================================================
-- Migration 28: Negative-stock guard for adjust_inventory_level
--
-- Load test (docs/LoadTestReport.md, finding F3) showed that while
-- `available = available + delta` is atomic (no lost updates), nothing stops
-- `available` from going negative: 300 concurrent -1 decrements against a
-- balance of 100 settled at -200, silently overselling stock.
--
-- This re-defines the function to reject any adjustment that would drive
-- `available` below zero, failing the booking with a clear, catchable error
-- (SQLSTATE 23514 check_violation) instead of going negative. The signature,
-- role gate, and audit-movement write are unchanged.
-- =============================================================================

create or replace function public.adjust_inventory_level(
  p_variant_id uuid,
  p_location_id uuid,
  p_delta int,
  p_reason text,
  p_reference_type text default 'manual',
  p_reference_id uuid default null
)
returns public.inventory_levels
language plpgsql
security definer
set search_path = public
as $$
declare
  v_level public.inventory_levels;
begin
  if not public.has_role(array['owner', 'manager']) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  insert into public.inventory_levels (variant_id, location_id, available, committed)
  values (p_variant_id, p_location_id, 0, 0)
  on conflict (variant_id, location_id) do nothing;

  -- Atomic AND guarded: the row lock taken by UPDATE serializes concurrent
  -- adjustments, and the `available + p_delta >= 0` predicate refuses any
  -- decrement that would oversell. A refused update returns no row.
  update public.inventory_levels
  set available = available + p_delta
  where variant_id = p_variant_id
    and location_id = p_location_id
    and available + p_delta >= 0
  returning * into v_level;

  if not found then
    raise exception
      'insufficient_stock: adjusting by % would drive available below zero', p_delta
      using errcode = '23514';
  end if;

  insert into public.inventory_movements
    (variant_id, location_id, delta, reason, reference_type, reference_id, user_id)
  values
    (p_variant_id, p_location_id, p_delta, p_reason, p_reference_type, p_reference_id, auth.uid());

  return v_level;
end;
$$;

comment on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid) is
  'Atomically adjusts inventory_levels.available by delta (rejecting any decrement that would go below 0) and records the inventory_movements audit row (spec 6.4). owner/manager only.';

grant execute on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid) to authenticated;
