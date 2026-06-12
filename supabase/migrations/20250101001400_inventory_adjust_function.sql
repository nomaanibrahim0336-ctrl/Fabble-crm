-- =============================================================================
-- Migration 15: adjust_inventory_level() RPC (spec 6.4 / 13.7)
--
-- Atomically applies a stock adjustment (available += delta) and records the
-- inventory_movements audit row in one statement, avoiding the read-then-
-- write race the table comment warns about. owner/manager only (mirrors the
-- inventory.adjust capability and inventory_levels/inventory_movements RLS).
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

  update public.inventory_levels
  set available = available + p_delta
  where variant_id = p_variant_id and location_id = p_location_id
  returning * into v_level;

  insert into public.inventory_movements
    (variant_id, location_id, delta, reason, reference_type, reference_id, user_id)
  values
    (p_variant_id, p_location_id, p_delta, p_reason, p_reference_type, p_reference_id, auth.uid());

  return v_level;
end;
$$;

comment on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid) is
  'Atomically adjusts inventory_levels.available by delta and records the inventory_movements audit row (spec 6.4). owner/manager only.';

grant execute on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid) to authenticated;
