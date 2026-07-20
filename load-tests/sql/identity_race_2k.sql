-- Identity-merge race: many concurrent clients hammer the SAME small set of
-- "hot" phone numbers (simulating many simultaneous first-contacts from the
-- same customer across channels), via the real upsert_customer_by_phone RPC.
-- Correct behaviour: exactly one customer row per hot phone, no duplicates,
-- no deadlocks/errors, despite the concurrency.
\set hot_phone random(1, 50)
select upsert_customer_by_phone(
  jsonb_build_object(
    'phone', '+92300' || lpad(:hot_phone::text, 6, '0'),
    'full_name', 'Race Customer ' || :hot_phone,
    'source', 'loadtest'
  )
);
