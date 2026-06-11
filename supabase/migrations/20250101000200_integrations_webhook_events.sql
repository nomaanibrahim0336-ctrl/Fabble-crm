-- =============================================================================
-- Migration 3: Integrations credential vault + raw webhook log (spec 4.2)
-- =============================================================================

create table public.integrations (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in
    ('shopify', 'meta_ads', 'whatsapp', 'manychat',
     'leopards', 'tcs', 'postex', 'trax', 'website')),
  display_name text,
  status text not null default 'disconnected'
    check (status in ('connected', 'disconnected', 'error', 'expired')),
  auth_type text check (auth_type in ('oauth2', 'api_key', 'token')),
  credentials_encrypted bytea not null,        -- AES-256-GCM encrypted JSON (spec 9.1)
  scopes text[],
  external_account_id text,                    -- shop domain / ad account id / WABA id
  token_expires_at timestamptz,
  last_sync_at timestamptz,
  last_error text,
  connected_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.integrations is
  'Credential vault: one row per connected provider. credentials_encrypted is AES-256-GCM ciphertext, decrypted only in worker/API runtime.';
comment on column public.integrations.credentials_encrypted is
  'AES-256-GCM encrypted JSON (key from CREDENTIALS_ENC_KEY env, unique IV per record). Never exposed to the frontend.';

create index integrations_provider_idx on public.integrations (provider);

create trigger trg_integrations_updated_at
  before update on public.integrations
  for each row execute function public.set_updated_at();

-- Every inbound webhook is stored raw before processing (replayable, debuggable).
-- Rows transition received -> processing -> processed/failed/skipped, so the
-- table keeps updated_at despite being log-like.
create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  topic text,                                  -- 'orders/create', 'messages', ...
  external_id text,                            -- provider event id for idempotency
  payload jsonb not null,
  signature_valid boolean,
  status text not null default 'received'
    check (status in ('received', 'processing', 'processed', 'failed', 'skipped')),
  error text,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, external_id)               -- idempotency guard (spec 9.3)
);

comment on table public.webhook_events is
  'Raw inbound webhook store. UNIQUE (provider, external_id) makes duplicate deliveries no-ops. Retained 90 days (spec 9.7).';

create index webhook_events_status_created_idx on public.webhook_events (status, created_at);
create index webhook_events_provider_topic_idx on public.webhook_events (provider, topic);

create trigger trg_webhook_events_updated_at
  before update on public.webhook_events
  for each row execute function public.set_updated_at();

alter table public.integrations enable row level security;
alter table public.webhook_events enable row level security;
