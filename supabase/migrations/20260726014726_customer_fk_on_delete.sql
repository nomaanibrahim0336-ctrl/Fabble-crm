-- =============================================================================
-- Migration 36: explicit ON DELETE behavior for every FK referencing
-- customers.id.
--
-- orders.customer_id, conversations.customer_id and checkouts.customer_id
-- were all declared as a plain `references public.customers (id)` with no
-- ON DELETE clause, which defaults to ON DELETE NO ACTION. Nothing in the
-- app currently deletes a customers row, so this has never fired, but it
-- is a landmine for the first feature that does (an admin "delete
-- customer" action, or a GDPR/PIPEDA-style erasure request): the delete
-- would fail with a raw foreign-key-violation error the instant that
-- customer has ever placed an order, started a conversation, or abandoned
-- a checkout -- i.e. almost always, since those are exactly the customers
-- worth deleting.
--
-- The fix is ON DELETE SET NULL, not CASCADE: orders are financial/
-- operational records (COD reconciliation, inventory history, courier
-- CNs) and conversations/checkouts are support/attribution history --
-- none of them should ever be silently destroyed by deleting the person
-- they're associated with. Setting customer_id to NULL detaches the PII
-- link while preserving the record itself, which is also the behavior a
-- real erasure request needs (delete the person's identifying data, keep
-- the anonymized transaction for accounting/legal retention). All three
-- columns are already nullable, so SET NULL is valid without a data
-- migration.
--
-- Postgres names an inline, unnamed FK constraint `<table>_<column>_fkey`
-- by default -- the names below are exactly what these three `CREATE
-- TABLE` statements produced.
-- =============================================================================

alter table public.orders
  drop constraint orders_customer_id_fkey,
  add constraint orders_customer_id_fkey
    foreign key (customer_id) references public.customers (id) on delete set null;

alter table public.conversations
  drop constraint conversations_customer_id_fkey,
  add constraint conversations_customer_id_fkey
    foreign key (customer_id) references public.customers (id) on delete set null;

alter table public.checkouts
  drop constraint checkouts_customer_id_fkey,
  add constraint checkouts_customer_id_fkey
    foreign key (customer_id) references public.customers (id) on delete set null;
