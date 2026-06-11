-- =============================================================================
-- Migration 10: Automations (spec 4.9) — automation_rules, automation_runs
-- =============================================================================

create table public.automation_rules (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  "trigger" text not null,  -- 'order.created','order.confirmed','shipment.delivered',
                            -- 'shipment.failed_attempt','cart.abandoned','order.no_confirmation_24h'
  conditions jsonb,         -- {"channel":"shopify","city_in":["Karachi","Lahore"]}
  actions jsonb,            -- [{"type":"send_wa_template","template":"order_confirm","delay_min":0}]
  is_active boolean not null default true,
  run_count int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.automation_rules is
  'Trigger -> conditions -> actions rules evaluated by the automation-engine worker (spec 4.9 / 6.8).';

create index automation_rules_trigger_idx
  on public.automation_rules ("trigger")
  where is_active = true;

create trigger trg_automation_rules_updated_at
  before update on public.automation_rules
  for each row execute function public.set_updated_at();

-- Append-only run log. No updated_at: rows are written once by the worker.
create table public.automation_runs (
  id uuid primary key default gen_random_uuid(),
  rule_id uuid references public.automation_rules (id) on delete cascade,
  entity_id uuid,           -- the order/shipment/checkout the rule fired for
  status text check (status in ('success', 'failed', 'skipped')),
  detail jsonb,
  created_at timestamptz not null default now()
);

comment on table public.automation_runs is
  'Append-only execution log per rule, rendered in the rule run-log UI (spec 6.8).';

create index automation_runs_rule_id_idx
  on public.automation_runs (rule_id, created_at desc);
create index automation_runs_entity_id_idx on public.automation_runs (entity_id);

alter table public.automation_rules enable row level security;
alter table public.automation_runs enable row level security;
