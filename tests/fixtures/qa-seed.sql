-- =============================================================================
-- QA suite fixtures — provisions everything tests/ needs, WITHOUT requiring any
-- real third-party integration to be connected.
--
-- Run against the target database BEFORE the suite; run qa-teardown.sql after.
-- Idempotent: safe to re-run (every insert is ON CONFLICT DO NOTHING / guarded).
--
-- WHY THIS EXISTS
-- ---------------
-- The app has no signup or invite flow, so QA accounts cannot be created
-- through the UI — they must be inserted into auth.users + auth.identities
-- directly. Separately, four specs (inbox.e2e, ads.e2e) self-skip unless a
-- WhatsApp conversation with an open 24h window and at least one ad campaign
-- exist. Those two specs do NOT require the WhatsApp/Meta integrations to be
-- connected:
--   * the inbox composer renders on `can(role,'inbox.send')` — a pure ROLE
--     check (inbox/page.tsx) — plus channel='whatsapp' and a recent
--     last_inbound_at. Nothing consults integrations.status.
--   * both specs assert on the outgoing REQUEST (page.waitForRequest), not on
--     the response, so a disconnected provider does not fail them.
-- Net effect: with these fixtures the suite runs end-to-end against a database
-- with zero live provider credentials, and — because WhatsApp is not connected
-- — the inbox spec provably cannot deliver a real message to a real customer.
--
-- EVERY row created here is tagged 'qa-e2e' / 'QA E2E' so teardown is exact.
-- The password below is a throwaway QA credential; rotate it per run and never
-- reuse a real one.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Three role-scoped QA accounts (owner / manager / viewer).
--    Field-for-field identical to a real Supabase-created account: bcrypt
--    ($2a$, 60 chars) via pgcrypto, aud/role='authenticated', the shared
--    instance_id, a confirmed email, and a matching auth.identities row whose
--    provider_id equals the user id and whose identity_data carries
--    sub/email/email_verified. Omitting any of these makes GoTrue reject login.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_password text := 'QaE2E-Test-Pass-9f31!';
  r record;
  v_id uuid;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('qa-e2e-owner@fabble-crm-test.invalid',   'QA E2E Owner',   'owner'),
      ('qa-e2e-manager@fabble-crm-test.invalid', 'QA E2E Manager', 'manager'),
      ('qa-e2e-viewer@fabble-crm-test.invalid',  'QA E2E Viewer',  'viewer')
    ) AS t(email, full_name, role)
  LOOP
    SELECT id INTO v_id FROM auth.users WHERE email = r.email;

    IF v_id IS NULL THEN
      v_id := gen_random_uuid();

      INSERT INTO auth.users (
        instance_id, id, aud, role, email, encrypted_password,
        email_confirmed_at, created_at, updated_at,
        raw_app_meta_data, raw_user_meta_data,
        confirmation_token, recovery_token, email_change_token_new, email_change,
        is_super_admin, is_sso_user, is_anonymous
      ) VALUES (
        '00000000-0000-0000-0000-000000000000',
        v_id, 'authenticated', 'authenticated', r.email,
        crypt(v_password, gen_salt('bf')),
        now(), now(), now(),
        '{"provider":"email","providers":["email"]}'::jsonb,
        jsonb_build_object('full_name', r.full_name),
        '', '', '', '',
        false, false, false
      );

      INSERT INTO auth.identities (
        id, user_id, provider_id, identity_data, provider,
        last_sign_in_at, created_at, updated_at
      ) VALUES (
        gen_random_uuid(), v_id, v_id::text,
        jsonb_build_object(
          'sub', v_id::text, 'email', r.email,
          'email_verified', true, 'phone_verified', false
        ),
        'email', now(), now(), now()
      );
    END IF;

    -- handle_new_user() seeds every account as 'viewer' (or 'owner' if it is
    -- the very first row in profiles), so the intended role is set explicitly.
    UPDATE public.profiles
       SET role = r.role, is_active = true
     WHERE id = v_id;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 2. A dedicated QA customer — so the seeded conversation never lands in a
--    real customer's inbox.
-- ---------------------------------------------------------------------------
INSERT INTO public.customers (full_name, phone, source)
SELECT 'QA E2E Fixture Customer', '+923000000199', 'manual'
WHERE NOT EXISTS (SELECT 1 FROM public.customers WHERE phone = '+923000000199');

-- ---------------------------------------------------------------------------
-- 3. A WhatsApp conversation with an OPEN 24h window.
--    last_inbound_at = now() is what makes the Reply composer render
--    (isWithinWhatsAppWindow); without it only the template picker shows and
--    inbox.e2e.spec.ts self-skips.
-- ---------------------------------------------------------------------------
INSERT INTO public.conversations (
  customer_id, channel, external_thread_id, status,
  last_message_at, last_message_preview, last_inbound_at, unread_count
)
SELECT
  c.id, 'whatsapp', 'qa-e2e-thread-001', 'open',
  now(), 'QA E2E fixture — inbound message', now(), 1
FROM public.customers c
WHERE c.phone = '+923000000199'
  AND NOT EXISTS (
    SELECT 1 FROM public.conversations WHERE external_thread_id = 'qa-e2e-thread-001'
  );

-- An inbound message so the thread renders with content.
INSERT INTO public.messages (conversation_id, direction, sender, type, body, status, sent_at)
SELECT v.id, 'inbound', 'customer', 'text', 'QA E2E fixture — inbound message', NULL, now()
FROM public.conversations v
WHERE v.external_thread_id = 'qa-e2e-thread-001'
  AND NOT EXISTS (
    SELECT 1 FROM public.messages m
    WHERE m.conversation_id = v.id AND m.body = 'QA E2E fixture — inbound message'
  );

-- ---------------------------------------------------------------------------
-- 4. An ad campaign so /ads renders rows and the Sync / Budget controls appear.
--    ads.e2e.spec.ts opens the budget dialog but deliberately never submits, so
--    no live Meta call is made even once Meta Ads IS connected.
-- ---------------------------------------------------------------------------
INSERT INTO public.campaigns (meta_campaign_id, name, objective, status, daily_budget)
SELECT 'qa-e2e-campaign-001', 'QA E2E Fixture Campaign', 'OUTCOME_SALES', 'ACTIVE', 1000
WHERE NOT EXISTS (
  SELECT 1 FROM public.campaigns WHERE meta_campaign_id = 'qa-e2e-campaign-001'
);

-- ---------------------------------------------------------------------------
-- 5. Report what now exists.
-- ---------------------------------------------------------------------------
SELECT 'qa_accounts'      AS fixture, count(*)::text AS n FROM auth.users WHERE email LIKE 'qa-e2e-%@fabble-crm-test.invalid'
UNION ALL SELECT 'qa_customer',      count(*)::text FROM public.customers     WHERE phone = '+923000000199'
UNION ALL SELECT 'qa_conversation',  count(*)::text FROM public.conversations WHERE external_thread_id = 'qa-e2e-thread-001'
UNION ALL SELECT 'qa_campaign',      count(*)::text FROM public.campaigns     WHERE meta_campaign_id = 'qa-e2e-campaign-001'
ORDER BY 1;
