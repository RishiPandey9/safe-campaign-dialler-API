-- Safe Campaign Dialler: schema
-- Run in the Supabase SQL Editor (or with psql against DATABASE_URL).

create extension if not exists pgcrypto;

create table if not exists workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  api_key_hash text not null unique,
  balance_minutes integer not null default 0 check (balance_minutes >= 0),
  max_concurrent integer not null default 5 check (max_concurrent >= 0),
  active_calls integer not null default 0 check (active_calls >= 0),
  created_at timestamptz not null default now()
);

create table if not exists campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  name text not null,
  status text not null default 'draft' check (status in ('draft', 'running', 'paused', 'completed')),
  pause_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz
);
create index if not exists campaigns_workspace_idx on campaigns (workspace_id, status);

create table if not exists leads (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references campaigns(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  phone_e164 text not null,
  name text,
  is_foreign boolean not null default false,
  status text not null default 'queued'
    check (status in ('queued', 'dialling', 'retry_scheduled', 'answered', 'failed', 'invalid_number', 'dnc_blocked')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default now(),
  last_call_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (campaign_id, phone_e164)
);
create index if not exists leads_claim_idx on leads (campaign_id, status, next_attempt_at)
  where status in ('queued', 'retry_scheduled');

create table if not exists calls (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  campaign_id uuid not null references campaigns(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  status text not null default 'dialling'
    check (status in ('dialling', 'in_progress', 'answered', 'busy', 'no_answer', 'failed', 'invalid_number', 'dnc', 'timed_out')),
  outcome text,
  reserved_minutes integer not null check (reserved_minutes >= 0),
  billed_minutes integer check (billed_minutes >= 0),
  duration_seconds integer,
  started_at timestamptz not null default now(),
  settled_at timestamptz
);
create index if not exists calls_open_idx on calls (status, started_at)
  where status in ('dialling', 'in_progress');
create index if not exists calls_workspace_idx on calls (workspace_id);
create index if not exists calls_campaign_idx on calls (campaign_id);

create table if not exists dnc_numbers (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  phone_e164 text not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, phone_e164)
);

create table if not exists idempotency_keys (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  key text not null,
  request_hash text not null,
  state text not null default 'in_progress' check (state in ('in_progress', 'completed')),
  status integer,
  body jsonb,
  created_at timestamptz not null default now(),
  primary key (workspace_id, key)
);

-- Row level security: app uses the service role on the server only.
alter table workspaces enable row level security;
alter table campaigns enable row level security;
alter table leads enable row level security;
alter table calls enable row level security;
alter table dnc_numbers enable row level security;
alter table idempotency_keys enable row level security;
