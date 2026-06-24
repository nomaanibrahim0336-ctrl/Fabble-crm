-- =============================================================================
-- Migration 32: columns needed to queue outbound WhatsApp sends
--
-- The `message-send` queue (apps/worker/src/handlers/message-send) replaces
-- the inline `WhatsAppClient.sendTemplate()` call previously made by the
-- `send_wa_template` automation action. The action now writes a `pending`
-- `messages` row up front and enqueues a job referencing it; the worker
-- loads the row, calls the Graph API, then updates it to `sent`/`failed`.
-- Template sends need the template's language + body components to survive
-- that round trip, and failed sends need somewhere to record why.
-- =============================================================================

alter table public.messages
  add column template_language text,
  add column template_components jsonb,
  add column error text;

comment on column public.messages.template_language is
  'WhatsApp template language code (e.g. "en"). Set only for type=template rows sent via the message-send queue.';
comment on column public.messages.template_components is
  'WhatsApp template components array (Graph API shape) as sent. Set only for type=template rows sent via the message-send queue.';
comment on column public.messages.error is
  'Delivery failure reason, set by the message-send worker when a queued send fails. Cleared on a subsequent successful send.';
