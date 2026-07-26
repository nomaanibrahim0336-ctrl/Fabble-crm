-- =============================================================================
-- Migration 37: atomic adjustment of inventory_levels.committed
--
-- Migration 28 made `available` safe against concurrent adjustment by
-- rewriting adjust_inventory_level() as a single guarded UPDATE. It did
-- nothing for `committed`, and nothing else ever did either: every writer of
-- that column in the codebase does a JS-side read-modify-write —
--
--   apps/web/src/lib/inventory.ts                    (order confirm/cancel/edit)
--   apps/web/src/app/api/orders/bulk/status/route.ts (a second copy)
--   apps/worker/src/handlers/courier-tracking-poll.ts(return release, batched)
--   apps/worker/src/handlers/leopards/index.ts       (via the poll helper)
--
-- — i.e. SELECT committed, then UPDATE committed = f(value read). Two
-- concurrent confirms for the same variant both read committed=5 and both
-- write 6: one hold is silently lost, and the order it belonged to is now
-- overselling. The `Math.max(0, ...)` at each call site reads like a floor
-- guard but is applied to an already-stale value, so it clamps the wrong
-- number rather than preventing the lost update.
--
-- This adds the missing counterpart to adjust_inventory_level(): a single
-- UPDATE that reads and writes `committed` inside one statement, so the row
-- lock Postgres takes for the UPDATE serializes concurrent callers and
-- `greatest(0, ...)` is evaluated against the post-lock tuple.
--
-- Deliberately NOT gated on has_role(): unlike adjust_inventory_level (which
-- is invoked with the caller's own client from /api/inventory/adjust and
-- therefore has a real auth.uid()), this function is called from the worker,
-- where there is no authenticated user at all. It is instead made
-- unreachable from any client by revoking EXECUTE from anon/authenticated —
-- only service-role, server-side code can call it, and every call site is
-- already behind its own authorization check.
--
-- Also adds the CHECK constraint `committed` never had. Any pre-existing
-- negative value would block this migration; that is intentional (it would
-- be evidence of the very lost-update bug this fixes, and should be
-- inspected rather than silently clamped).
-- =============================================================================

create or replace function public.adjust_committed_inventory(
  p_variant_id uuid,
  p_location_id uuid,
  p_delta int
)
returns public.inventory_levels
language plpgsql
security definer
set search_path = public
as $$
declare
  v_level public.inventory_levels;
begin
  -- Ensure the row exists so the UPDATE below always has a target. Seeded at
  -- committed = 0, never at p_delta -- the UPDATE applies the delta exactly
  -- once, whether or not this insert created the row.
  insert into public.inventory_levels (variant_id, location_id, available, committed)
  values (p_variant_id, p_location_id, 0, 0)
  on conflict (variant_id, location_id) do nothing;

  -- Atomic: `committed + p_delta` is evaluated against the locked tuple, not
  -- against a value read in an earlier round trip. greatest(0, ...) floors a
  -- release that would otherwise go negative (e.g. a return processed twice
  -- by both the Leopards push and the tracking poll) without failing the
  -- caller -- releasing more than was held is a no-op, not an error.
  update public.inventory_levels
  set committed = greatest(0, committed + p_delta)
  where variant_id = p_variant_id
    and location_id = p_location_id
  returning * into v_level;

  return v_level;
end;
$$;

comment on function public.adjust_committed_inventory(uuid, uuid, int) is
  'Atomically adjusts inventory_levels.committed by delta, flooring at 0. The committed-column counterpart to adjust_inventory_level(). Service-role only: called server-side (API routes + worker) as a side effect of an already-authorized order/shipment transition, so it carries no has_role gate and is not reachable from a client.';

revoke execute on function public.adjust_committed_inventory(uuid, uuid, int) from public;
revoke execute on function public.adjust_committed_inventory(uuid, uuid, int) from anon;
revoke execute on function public.adjust_committed_inventory(uuid, uuid, int) from authenticated;
grant execute on function public.adjust_committed_inventory(uuid, uuid, int) to service_role;

alter table public.inventory_levels
  add constraint inventory_levels_committed_non_negative
  check (committed >= 0);
