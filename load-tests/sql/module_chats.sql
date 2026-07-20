-- Chats module: real inbound-message pipeline shape (conversation upsert RPC
-- -> messages insert -> 25-row history fetch matching the inbox thread view).
\set cust random(1, 4000)
with cust as (
  select id from customers offset (:cust - 1) limit 1
),
conv as (
  select upsert_inbound_conversation(cust.id, 'whatsapp', 'load-thread-' || :cust, 'Inbound load test', now()) as id from cust
),
ins as (
  insert into messages (conversation_id, direction, sender, type, body, status, sent_at)
  select id, 'inbound', 'customer', 'text', 'Load test inbound', 'received', now() from conv
  returning conversation_id
)
select m.* from messages m join ins on m.conversation_id = ins.conversation_id
order by m.created_at desc limit 25;
