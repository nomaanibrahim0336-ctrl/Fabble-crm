-- =============================================================================
-- Migration 65: Restore the negative-stock guard on adjust_inventory_level
--
-- Migration 28 (20250101002700) added the oversell guard after load-test
-- finding F3: the `available + p_delta >= 0` UPDATE predicate plus an
-- `insufficient_stock` raise (SQLSTATE 23514) so 300 concurrent -1
-- decrements against a balance of 100 stop at exactly 0 instead of -200.
--
-- Migration 50 (20260731020000_accounting_v2_fixes.sql) replaced the
-- function with a 7-arg version to thread p_unit_cost through to the WAC
-- trigger — but its body was copied from the PRE-guard version, silently
-- dropping both the predicate and the raise. A fresh fully-migrated
-- database (and production, verified 2026-08-20) therefore had no oversell
-- protection at all; the 10k-user load re-run reproduced the original
-- -200 oversell exactly.
--
-- This recreates the 7-arg function as migration 50 defined it, with the
-- guard from migration 28 put back. Signature, role gate, WAC unit_cost
-- pass-through and the audit-movement write are unchanged, so all existing
-- callers keep working; decrements that would oversell once again fail with
-- the catchable 23514 instead of going negative.
-- =============================================================================

create or replace function public.adjust_inventory_level(
  p_variant_id uuid,
  p_location_id uuid,
  p_delta int,
  p_reason text,
  p_reference_type text default 'manual',
  p_reference_id uuid default null,
  p_unit_cost numeric default null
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
    (variant_id, location_id, delta, reason, reference_type, reference_id, unit_cost, user_id)
  values
    (p_variant_id, p_location_id, p_delta, p_reason, p_reference_type, p_reference_id, p_unit_cost, auth.uid());

  return v_level;
end;
$$;

comment on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid, numeric) is
  'Atomically adjusts inventory_levels.available by delta (rejecting any decrement that would go below 0, SQLSTATE 23514) and records the inventory_movements audit row (spec 6.4). For reason=purchase, p_unit_cost drives the weighted-average-cost trigger. owner/manager only.';

grant execute on function public.adjust_inventory_level(uuid, uuid, int, text, text, uuid, numeric) to authenticated;
