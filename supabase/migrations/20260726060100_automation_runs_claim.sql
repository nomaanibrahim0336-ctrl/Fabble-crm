-- =============================================================================
-- Migration 38: make automation_runs a claim record, not just a log
--
-- apps/worker/src/handlers/automations/index.ts guards against re-running a
-- rule by SELECTing automation_runs for (entity_id, rule_id) and skipping any
-- rule that already has a row. That is a read-then-act TOCTOU with nothing
-- behind it: `automation_runs` has only two non-unique indexes, so two
-- concurrent deliveries of the same trigger (a duplicate enqueue, or two
-- workers picking up a stalled job) both read an empty set, both execute the
-- rule's actions, and both insert a run row afterwards. For a rule whose
-- first action is `send_wa_template`, that is a duplicate WhatsApp message
-- delivered to a real customer.
--
-- This converts the row from an after-the-fact log entry into a claim taken
-- BEFORE the actions run, enforced by the database:
--
--   1. A partial unique index on (rule_id, entity_id) so a second concurrent
--      claim raises 23505 instead of silently succeeding. Partial because
--      both columns are nullable, and Postgres treats NULLs as distinct --
--      being explicit here documents that only fully-populated pairs are
--      constrained.
--   2. 'running' added to the status CHECK, so a claim can be recorded
--      before the outcome is known and updated in place afterwards.
--
-- Pre-existing duplicate pairs would block the index, so they are collapsed
-- to the most recent row first. Any such duplicate is itself evidence of the
-- race this migration closes.
--
-- Note this makes the table no longer strictly append-only (a claim row is
-- updated once, from 'running' to its terminal status); the original table
-- comment said otherwise and is corrected below.
-- =============================================================================

-- 1. Collapse any existing duplicate (rule_id, entity_id) pairs, keeping the
-- most recent row. Ties on created_at are broken by id so the delete is
-- deterministic.
delete from public.automation_runs a
using public.automation_runs b
where a.rule_id = b.rule_id
  and a.entity_id = b.entity_id
  and a.rule_id is not null
  and a.entity_id is not null
  and (a.created_at < b.created_at
       or (a.created_at = b.created_at and a.id < b.id));

-- 2. Allow the intermediate 'running' state.
alter table public.automation_runs
  drop constraint automation_runs_status_check;

alter table public.automation_runs
  add constraint automation_runs_status_check
  check (status in ('running', 'success', 'failed', 'skipped'));

-- 3. The claim constraint itself.
create unique index automation_runs_rule_entity_uniq
  on public.automation_runs (rule_id, entity_id)
  where rule_id is not null and entity_id is not null;

comment on table public.automation_runs is
  'One row per (rule, entity) execution, rendered in the rule run-log UI (spec 6.8). The row is INSERTed as a claim with status=running before the actions execute -- the unique index on (rule_id, entity_id) is what makes concurrent delivery of the same trigger idempotent -- then updated in place to its terminal status.';
