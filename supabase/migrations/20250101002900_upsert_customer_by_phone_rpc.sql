-- =============================================================================
-- Migration 30: Atomic customer-by-phone upsert RPC (load test findings F1/F2)
--
-- Identity resolution (packages/shared/src/identity.ts) does a non-atomic
-- SELECT-by-phone -> if-miss INSERT. Under a burst of concurrent first-contact
-- messages from the same phone, two transactions both miss and both insert,
-- and one fails with 23505 (reproduced in docs/LoadTestReport.md). The app's
-- catch-23505-and-reread recovery keeps it correct, but does redundant work.
--
-- This RPC removes the race at the source with a single atomic statement.
-- NOTE (finding F2): the phone uniqueness is a *partial* unique index
--   (... WHERE phone IS NOT NULL), so a plain `ON CONFLICT (phone)` raises
--   "no unique or exclusion constraint matching the ON CONFLICT specification".
--   The conflict target must repeat the predicate, as below.
--
-- The function only handles the phone path (the dominant case and the one
-- that races on the master key); the caller keeps its existing logic for
-- channel-id-only identities. It returns the id of the row that now owns the
-- phone, creating it if absent — never erroring on a concurrent insert. Field
-- merging (fill-missing) stays in the caller, applied to the returned row.
-- =============================================================================

create or replace function public.upsert_customer_by_phone(p_incoming jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_phone text := nullif(p_incoming ->> 'phone', '');
begin
  if v_phone is null then
    raise exception 'upsert_customer_by_phone: p_incoming.phone is required'
      using errcode = '22023';
  end if;

  insert into public.customers (
    phone, wa_id, shopify_customer_id, manychat_subscriber_id,
    instagram_username, facebook_psid, email, full_name, city, address, source
  )
  values (
    v_phone,
    nullif(p_incoming ->> 'wa_id', ''),
    nullif(p_incoming ->> 'shopify_customer_id', ''),
    nullif(p_incoming ->> 'manychat_subscriber_id', ''),
    nullif(p_incoming ->> 'instagram_username', ''),
    nullif(p_incoming ->> 'facebook_psid', ''),
    nullif(p_incoming ->> 'email', ''),
    nullif(p_incoming ->> 'full_name', ''),
    nullif(p_incoming ->> 'city', ''),
    nullif(p_incoming ->> 'address', ''),
    nullif(p_incoming ->> 'source', '')
  )
  on conflict (phone) where phone is not null
  do update set updated_at = now()  -- no-op touch so RETURNING yields the row
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.upsert_customer_by_phone(jsonb) is
  'Atomically returns the customer id owning p_incoming.phone, creating the row if absent. Eliminates the identity-merge 23505 race (load test F1/F2). Caller applies fill-missing merge to the returned row.';

grant execute on function public.upsert_customer_by_phone(jsonb) to authenticated, service_role;
