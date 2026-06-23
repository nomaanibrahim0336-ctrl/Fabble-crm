-- =============================================================================
-- Migration 31: Atomic inbound-conversation upsert RPC
--
-- Both `apps/worker/src/handlers/whatsapp/index.ts` (upsertWhatsAppConversation)
-- and `apps/web/src/app/api/inbound/manychat/lead/route.ts` did a non-atomic
-- SELECT-by-(channel, external_thread_id) -> if-miss INSERT else UPDATE. Under
-- concurrent first-contact deliveries on the same thread (e.g. a retried
-- webhook racing the original, or two rapid inbound messages before the first
-- transaction commits), both can miss the SELECT and then both try to INSERT,
-- and the second hits 23505 on the `(channel, external_thread_id)` unique
-- constraint — the same race shape as F1/F2 on `customers.phone`, just on the
-- conversation thread key instead of the identity key.
--
-- This RPC closes it with a single atomic INSERT ... ON CONFLICT DO UPDATE,
-- mirroring `upsert_customer_by_phone`. It always bumps `unread_count` by 1
-- (the caller no longer needs to read the existing count first) and returns
-- the conversation id.
-- =============================================================================

create or replace function public.upsert_inbound_conversation(
  p_customer_id uuid,
  p_channel text,
  p_external_thread_id text,
  p_preview text,
  p_occurred_at timestamptz
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  insert into public.conversations (
    customer_id, channel, external_thread_id, status,
    last_message_at, last_inbound_at, last_message_preview, unread_count
  )
  values (
    p_customer_id, p_channel, p_external_thread_id, 'open',
    p_occurred_at, p_occurred_at, p_preview, 1
  )
  on conflict (channel, external_thread_id) do update set
    customer_id = excluded.customer_id,
    last_message_at = excluded.last_message_at,
    last_inbound_at = excluded.last_inbound_at,
    last_message_preview = excluded.last_message_preview,
    unread_count = public.conversations.unread_count + 1,
    status = 'open'
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.upsert_inbound_conversation(uuid, text, text, text, timestamptz) is
  'Atomically finds-or-creates the conversations row for (channel, external_thread_id) and bumps inbox bookkeeping. Eliminates the conversation-upsert 23505 race on concurrent inbound deliveries.';

grant execute on function public.upsert_inbound_conversation(uuid, text, text, text, timestamptz) to authenticated, service_role;
