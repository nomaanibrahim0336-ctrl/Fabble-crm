-- =============================================================================
-- Migration 17: WhatsApp 24h customer-service window (spec 5.3 / 6.5)
-- =============================================================================

alter table public.conversations
  add column last_inbound_at timestamptz;

comment on column public.conversations.last_inbound_at is
  'Timestamp of the most recent inbound customer message. Free-form WhatsApp '
  'replies are only allowed within 24h of this timestamp (spec 5.3); after '
  'that the composer must fall back to an approved template.';
