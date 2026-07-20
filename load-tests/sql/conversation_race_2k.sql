-- Inbound-conversation upsert race: many concurrent inbound-webhook-style
-- calls for the SAME 50 hot WhatsApp threads (matches the 3k-v2 report's
-- test #6). Correct behaviour: exactly one conversation row per hot thread,
-- unread_count accumulates correctly (no lost updates), no duplicate rows.
\set hot random(1, 50)
select upsert_inbound_conversation(
  (select customer_id from hot_customers_lookup where n = :hot),
  'whatsapp',
  'hot-thread-' || :hot,
  'Load test inbound message',
  now()
);
