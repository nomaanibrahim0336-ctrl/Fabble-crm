-- Message-send queue write contention (matches 3k-v2 report test #7):
-- messages insert (status already 'sent', matching the real code path in
-- send-outbound.ts) + conversations last_message_at/preview update, 40
-- clients x 50 hot conversations. Correct behaviour: every message lands,
-- every conversation's last_message_at/preview reflects the latest write,
-- no deadlocks.
\set hot random(1, 50)
\set uniq random(1, 100000000)
with target as (
  select conversation_id from hot_conversations_lookup where n = :hot
)
insert into messages (conversation_id, direction, sender, type, body, status, sent_at)
select conversation_id, 'outbound', 'agent', 'text', 'Load test outbound ' || :uniq, 'sent', now()
from target;

with target as (
  select conversation_id from hot_conversations_lookup where n = :hot
)
update conversations c
set last_message_at = now(), last_message_preview = 'Load test outbound ' || :uniq, status = 'open'
from target where c.id = target.conversation_id;
