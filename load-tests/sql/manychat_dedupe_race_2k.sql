-- ManyChat order dedupe-key idempotency: simulates many concurrent/redelivered
-- webhook calls for the SAME 20 "hot" checkouts (ManyChat retries on any
-- non-2xx/timeout, with no delivery id to dedupe on at the HTTP layer — this
-- session's fix relies entirely on this DB-level unique constraint as the
-- real guard). Correct behaviour: exactly one order row per hot dedupe key,
-- no matter how many concurrent inserts race for it.
\set hot random(1, 20)
\set uniq random(1, 100000000)
insert into orders (order_number, channel, status, payment_method, payment_status, subtotal, shipping_fee, discount, total, source_dedupe_key)
values ('RACE-' || :uniq, 'instagram_dm', 'new', 'cod', 'pending', 1000, 0, 0, 1000, 'manychat:hotkey' || :hot)
on conflict (source_dedupe_key) do nothing;
