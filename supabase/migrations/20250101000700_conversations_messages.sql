-- =============================================================================
-- Migration 8: Unified inbox (spec 4.7) — conversations, messages
-- =============================================================================

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid references public.customers (id),
  channel text not null check (channel in
    ('whatsapp', 'instagram', 'facebook', 'manychat')),
  external_thread_id text not null,   -- wa_id / PSID / subscriber id
  status text not null default 'open'
    check (status in ('open', 'pending', 'resolved', 'snoozed')),
  assigned_to uuid references public.profiles (id) on delete set null,
  last_message_at timestamptz,
  last_message_preview text,
  unread_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (channel, external_thread_id)
);

comment on table public.conversations is
  'One thread per channel identity. UNIQUE (channel, external_thread_id) lets webhook handlers upsert idempotently (spec 4.7).';

create index conversations_customer_id_idx on public.conversations (customer_id);
create index conversations_assigned_to_idx on public.conversations (assigned_to);
create index conversations_inbox_list_idx
  on public.conversations (status, last_message_at desc);

create trigger trg_conversations_updated_at
  before update on public.conversations
  for each row execute function public.set_updated_at();

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  direction text not null check (direction in ('inbound', 'outbound')),
  sender text,                        -- 'customer','agent:<id>','bot','automation'
  type text,                          -- 'text','image','template','audio','order_card'
  body text,
  media_url text,                     -- Supabase Storage URL (Meta media URLs expire, spec 13.3)
  external_message_id text unique,    -- idempotency
  status text,                        -- sent/delivered/read/failed
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.messages is
  'Unified inbox messages. external_message_id UNIQUE makes duplicate webhook deliveries no-ops. Delivery receipts update status via the worker.';

create index messages_conversation_id_idx
  on public.messages (conversation_id, sent_at);

create trigger trg_messages_updated_at
  before update on public.messages
  for each row execute function public.set_updated_at();

alter table public.conversations enable row level security;
alter table public.messages enable row level security;
