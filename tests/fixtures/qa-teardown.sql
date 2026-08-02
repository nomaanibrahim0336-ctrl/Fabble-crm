-- =============================================================================
-- QA suite teardown — removes everything qa-seed.sql created, plus anything the
-- suite itself leaves behind. Run after every QA run.
--
-- Idempotent: safe to run repeatedly, and safe to run even if the seed was
-- never applied. Every predicate is anchored to a 'qa-e2e' / 'QA E2E' marker,
-- so real data is never matched.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Restore automation rules.
--    automations.e2e.spec.ts flips the first-listed rule's is_active and never
--    restores it. All seeded recipes ship inactive, so reset to inactive.
--    ⚠ If you have deliberately activated real rules, DELETE this statement and
--      restore your own captured baseline instead — this would switch them off.
-- ---------------------------------------------------------------------------
UPDATE public.automation_rules SET is_active = false WHERE is_active = true;

-- ---------------------------------------------------------------------------
-- 2. Fixture conversation + its messages (messages first: FK).
-- ---------------------------------------------------------------------------
DELETE FROM public.messages
WHERE conversation_id IN (
  SELECT id FROM public.conversations WHERE external_thread_id = 'qa-e2e-thread-001'
);

DELETE FROM public.conversations WHERE external_thread_id = 'qa-e2e-thread-001';

-- ---------------------------------------------------------------------------
-- 3. Fixture campaign.
-- ---------------------------------------------------------------------------
DELETE FROM public.campaigns WHERE meta_campaign_id = 'qa-e2e-campaign-001';

-- ---------------------------------------------------------------------------
-- 4. Anything the suite created itself but failed to clean up (a mid-run
--    failure can strand these). destructive-actions.e2e.spec.ts names its
--    fixtures 'QA E2E ...'; order_items go first for the FK.
-- ---------------------------------------------------------------------------
DELETE FROM public.order_items
WHERE order_id IN (SELECT id FROM public.orders WHERE shipping_name ILIKE 'QA E2E%');

DELETE FROM public.orders WHERE shipping_name ILIKE 'QA E2E%';

DELETE FROM public.variants
WHERE product_id IN (SELECT id FROM public.products WHERE title ILIKE 'QA E2E%');

DELETE FROM public.products WHERE title ILIKE 'QA E2E%';

DELETE FROM public.canned_responses WHERE title ILIKE 'QA E2E%' OR body ILIKE 'QA audit probe%';

-- ---------------------------------------------------------------------------
-- 5. Fixture customer, AND the customers the suite creates itself.
--    destructive-actions.e2e.spec.ts posts to /api/orders with a random
--    +9230012XXXXX phone, and the route resolves that through
--    upsertCustomerByIdentity -- so each run leaves behind a
--    'QA E2E Destructible Order' customer that outlives the order it was
--    created for. An earlier version of this script deleted only the
--    fixture customer below and missed those, leaving the customers table
--    at 16 instead of 14 after a run.
-- ---------------------------------------------------------------------------
DELETE FROM public.customers WHERE phone = '+923000000199';
DELETE FROM public.customers WHERE full_name ILIKE 'QA E2E%';

-- ---------------------------------------------------------------------------
-- 6. QA accounts LAST — profiles + identities cascade from auth.users
--    (profiles_id_fkey is ON DELETE CASCADE). Removing them closes the
--    privileged-owner credential the seed opened.
-- ---------------------------------------------------------------------------
DELETE FROM auth.users WHERE email LIKE 'qa-e2e-%@fabble-crm-test.invalid';

-- ---------------------------------------------------------------------------
-- 7. Verify: every count below must be 0.
-- ---------------------------------------------------------------------------
SELECT 'qa_accounts_left'      AS check, count(*)::text AS n FROM auth.users          WHERE email LIKE 'qa-e2e-%'
UNION ALL SELECT 'qa_customer_left',     count(*)::text FROM public.customers     WHERE phone = '+923000000199' OR full_name ILIKE 'QA E2E%'
UNION ALL SELECT 'qa_conversation_left', count(*)::text FROM public.conversations WHERE external_thread_id = 'qa-e2e-thread-001'
UNION ALL SELECT 'qa_campaign_left',     count(*)::text FROM public.campaigns     WHERE meta_campaign_id = 'qa-e2e-campaign-001'
UNION ALL SELECT 'qa_products_left',     count(*)::text FROM public.products      WHERE title ILIKE 'QA E2E%'
UNION ALL SELECT 'active_automations',   count(*)::text FROM public.automation_rules WHERE is_active = true
ORDER BY 1;
