-- =============================================================================
-- Migration 9: Marketing (spec 4.8)
-- ad_accounts, campaigns, ad_insights_daily, manychat_flows, wa_templates
-- =============================================================================

create table public.ad_accounts (
  id uuid primary key default gen_random_uuid(),
  integration_id uuid references public.integrations (id) on delete set null,
  meta_ad_account_id text unique,     -- act_XXXXXXXX
  name text,
  currency text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_ad_accounts_updated_at
  before update on public.ad_accounts
  for each row execute function public.set_updated_at();

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  ad_account_id uuid references public.ad_accounts (id) on delete cascade,
  meta_campaign_id text unique,
  name text,
  objective text,
  status text,                        -- ACTIVE/PAUSED/ARCHIVED (Meta values)
  daily_budget numeric(12,2),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index campaigns_ad_account_id_idx on public.campaigns (ad_account_id);
create index campaigns_status_idx on public.campaigns (status);

create trigger trg_campaigns_updated_at
  before update on public.campaigns
  for each row execute function public.set_updated_at();

-- Upserted by the meta-insights-sync job; keyed on (date, level, meta_object_id).
create table public.ad_insights_daily (
  id uuid primary key default gen_random_uuid(),
  date date not null,
  level text not null check (level in ('campaign', 'adset', 'ad')),
  meta_object_id text not null,
  campaign_id uuid references public.campaigns (id) on delete set null,
  spend numeric(12,2),
  impressions bigint,
  clicks int,
  ctr numeric(6,3),
  cpm numeric(10,2),
  purchases int,                      -- pixel purchases
  purchase_value numeric(12,2),
  messaging_conversations int,        -- for DM campaigns
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (date, level, meta_object_id)
);

comment on table public.ad_insights_daily is
  'Daily Meta insights per campaign/adset/ad. Joined with orders.attribution for True ROAS (delivered revenue vs spend, spec 5.2).';

create index ad_insights_daily_campaign_idx
  on public.ad_insights_daily (campaign_id, date);

create trigger trg_ad_insights_daily_updated_at
  before update on public.ad_insights_daily
  for each row execute function public.set_updated_at();

create table public.manychat_flows (
  id uuid primary key default gen_random_uuid(),
  manychat_flow_id text unique,
  name text,
  channel text,                       -- instagram/facebook/whatsapp
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger trg_manychat_flows_updated_at
  before update on public.manychat_flows
  for each row execute function public.set_updated_at();

create table public.wa_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  language text,                      -- 'en','ur'
  category text,                      -- 'UTILITY','MARKETING'
  body text,
  variables text[],                   -- ['customer_name','order_number','total']
  meta_template_id text,
  status text,                        -- APPROVED/PENDING/REJECTED
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.wa_templates is
  'WhatsApp message templates mirrored from the WABA. status tracks Meta approval; only APPROVED templates are sendable outside the 24h window.';

create index wa_templates_name_idx on public.wa_templates (name);
create index wa_templates_status_idx on public.wa_templates (status);

create trigger trg_wa_templates_updated_at
  before update on public.wa_templates
  for each row execute function public.set_updated_at();

alter table public.ad_accounts enable row level security;
alter table public.campaigns enable row level security;
alter table public.ad_insights_daily enable row level security;
alter table public.manychat_flows enable row level security;
alter table public.wa_templates enable row level security;
