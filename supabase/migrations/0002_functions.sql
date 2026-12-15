-- Safe Campaign Dialler: money and concurrency functions
-- Every guarantee is one transaction inside Postgres.

create or replace function hours_is_callable(p_now timestamptz)
returns boolean
language sql
stable
as $$
  select (p_now at time zone 'Asia/Kolkata')::time >= time '09:00'
     and (p_now at time zone 'Asia/Kolkata')::time < time '21:00';
$$;

create or replace function next_callable_at(p_now timestamptz)
returns timestamptz
language plpgsql
stable
as $$
declare
  local_ts timestamp := p_now at time zone 'Asia/Kolkata';
  local_date date := local_ts::date;
  local_time time := local_ts::time;
  target timestamp;
begin
  if local_time >= time '09:00' and local_time < time '21:00' then
    return p_now;
  elsif local_time < time '09:00' then
    target := local_date + time '09:00';
  else
    target := (local_date + 1) + time '09:00';
  end if;
  return target at time zone 'Asia/Kolkata';
end;
$$;

-- BAL-01, BAL-06: conditional UPDATE. Row lock serialises parallel attempts.
create or replace function reserve_minutes(p_ws uuid, p_minutes integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer;
begin
  if p_minutes < 0 then
    return false;
  end if;
  update workspaces
     set balance_minutes = balance_minutes - p_minutes
   where id = p_ws
     and balance_minutes >= p_minutes;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

-- CAP-01, CAP-03: conditional UPDATE on active_calls < max_concurrent.
create or replace function take_call_slot(p_ws uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer;
begin
  update workspaces
     set active_calls = active_calls + 1
   where id = p_ws
     and active_calls < max_concurrent;
  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

-- DIAL-01, DIAL-02, HOURS-05/07, DNC-01, CAP-01/02, BAL-02: one atomic claim.
create or replace function claim_next_lead(p_ws uuid, p_now timestamptz default now())
returns table (result text, call_id uuid, lead_id uuid, phone_e164 text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_lead leads%rowtype;
  v_call_id uuid;
  v_billed integer;
begin
  select l.*
    into v_lead
    from leads l
    join campaigns c on c.id = l.campaign_id
   where c.workspace_id = p_ws
     and c.status = 'running'
     and l.status in ('queued', 'retry_scheduled')
     and l.next_attempt_at <= p_now
   order by l.next_attempt_at, l.created_at
   limit 1
   for update of l skip locked;

  if not found then
    return query select 'none'::text, null::uuid, null::uuid, null::text;
    return;
  end if;

  -- HOURS-05, HOURS-07: re-check at dial time, move the lead to 09:00 IST.
  if not hours_is_callable(p_now) then
    update leads
       set next_attempt_at = next_callable_at(p_now), updated_at = p_now
     where id = v_lead.id;
    return query select 'outside_hours'::text, null::uuid, v_lead.id, v_lead.phone_e164;
    return;
  end if;

  -- DNC-01: DNC check and claim share one transaction.
  if exists (
    select 1 from dnc_numbers d
     where d.workspace_id = p_ws and d.phone_e164 = v_lead.phone_e164
  ) then
    update leads
       set status = 'dnc_blocked', updated_at = p_now
     where id = v_lead.id;
    return query select 'dnc'::text, null::uuid, v_lead.id, v_lead.phone_e164;
    return;
  end if;

  -- CAP-01: take a call slot.
  if not take_call_slot(p_ws) then
    return query select 'cap_full'::text, null::uuid, v_lead.id, v_lead.phone_e164;
    return;
  end if;

  -- BAL-02: reserve minutes. On failure, free the slot and pause the campaign.
  if not reserve_minutes(p_ws, 3) then
    update workspaces
       set active_calls = active_calls - 1
     where id = p_ws;
    update campaigns
       set status = 'paused', pause_reason = 'insufficient_balance', updated_at = p_now
     where id = v_lead.campaign_id
       and status = 'running';
    return query select 'no_balance'::text, null::uuid, v_lead.id, v_lead.phone_e164;
    return;
  end if;

  -- Commit the call row before the dialler is contacted (CB-06).
  insert into calls (workspace_id, campaign_id, lead_id, status, reserved_minutes, started_at)
  values (p_ws, v_lead.campaign_id, v_lead.id, 'dialling', 3, p_now)
  returning id into v_call_id;

  update leads
     set status = 'dialling',
         attempts = attempts + 1,
         last_call_id = v_call_id,
         updated_at = p_now
   where id = v_lead.id;

  return query select 'claimed'::text, v_call_id, v_lead.id, v_lead.phone_e164;
end;
$$;

-- CB-01, CB-04, CAP-04, BAL-03, BAL-08, LIFE-05: settle once, refund difference.
create or replace function settle_call(
  p_call uuid,
  p_outcome text,
  p_seconds integer,
  p_lead_status text,
  p_next_attempt_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_call calls%rowtype;
  v_billed integer;
  v_refund integer;
  v_remaining integer;
begin
  select *
    into v_call
    from calls
   where id = p_call
     and status in ('dialling', 'in_progress')
   for update;

  if not found then
    return false;
  end if;

  if p_outcome = 'invalid_number' then
    v_billed := 0;
  else
    v_billed := least(greatest(ceil(coalesce(p_seconds, 0) / 60.0)::integer, 0), v_call.reserved_minutes);
  end if;
  v_refund := v_call.reserved_minutes - v_billed;

  update workspaces
     set balance_minutes = balance_minutes + v_refund,
         active_calls = active_calls - 1
   where id = v_call.workspace_id;

  update calls
     set status = p_outcome,
         outcome = p_outcome,
         billed_minutes = v_billed,
         duration_seconds = coalesce(p_seconds, 0),
         settled_at = now()
   where id = p_call;

  update leads
     set status = p_lead_status,
         next_attempt_at = coalesce(p_next_attempt_at, next_attempt_at),
         updated_at = now()
   where id = v_call.lead_id;

  -- LIFE-05: complete the campaign when no lead is still pending or dialling.
  select count(*) into v_remaining
    from leads
   where campaign_id = v_call.campaign_id
     and status in ('queued', 'retry_scheduled', 'dialling');

  if v_remaining = 0 then
    update campaigns
       set status = 'completed', completed_at = now(), updated_at = now()
     where id = v_call.campaign_id
       and status <> 'completed';
  end if;

  return true;
end;
$$;

-- CB-05, CAP-05: dialler threw after commit. Refund all, free slot, requeue lead.
create or replace function release_failed_dial(p_call uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_call calls%rowtype;
begin
  select *
    into v_call
    from calls
   where id = p_call
     and status in ('dialling', 'in_progress')
   for update;

  if not found then
    return false;
  end if;

  update workspaces
     set balance_minutes = balance_minutes + v_call.reserved_minutes,
         active_calls = active_calls - 1
   where id = v_call.workspace_id;

  update calls
     set status = 'failed', outcome = 'dialler_error', billed_minutes = 0, settled_at = now()
   where id = p_call;

  update leads
     set status = 'queued',
         attempts = greatest(attempts - 1, 0),
         next_attempt_at = now(),
         updated_at = now()
   where id = v_call.lead_id;

  return true;
end;
$$;

-- OPS-02, CB-04: timed-out calls are refunded in full and the slot is freed.
create or replace function sweep_stuck_calls(p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_call calls%rowtype;
  v_count integer := 0;
begin
  for v_call in
    select *
      from calls
     where status in ('dialling', 'in_progress')
       and started_at < p_now - interval '10 minutes'
     for update skip locked
  loop
    update workspaces
       set balance_minutes = balance_minutes + v_call.reserved_minutes,
           active_calls = active_calls - 1
     where id = v_call.workspace_id;

    update calls
       set status = 'timed_out', outcome = 'timed_out', billed_minutes = 0, settled_at = p_now
     where id = v_call.id;

    update leads
       set status = 'queued',
           next_attempt_at = next_callable_at(p_now),
           updated_at = p_now
     where id = v_call.lead_id
       and status = 'dialling';

    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

-- IDEM-01..05, OPS-04: new / replay / mismatch / in_progress.
create or replace function begin_idempotent(p_ws uuid, p_key text, p_request_hash text)
returns table (state text, status integer, body jsonb)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row idempotency_keys%rowtype;
  v_inserted integer;
begin
  -- Expire stale keys so abandoned in-progress requests can be retried.
  delete from idempotency_keys
   where workspace_id = p_ws
     and key = p_key
     and created_at < now() - interval '24 hours';

  insert into idempotency_keys (workspace_id, key, request_hash, state)
  values (p_ws, p_key, p_request_hash, 'in_progress')
  on conflict (workspace_id, key) do nothing;

  get diagnostics v_inserted = row_count;
  if v_inserted = 1 then
    return query select 'new'::text, null::integer, null::jsonb;
    return;
  end if;

  -- Concurrent duplicate waits here on the row lock.
  select *
    into v_row
    from idempotency_keys
   where workspace_id = p_ws and key = p_key
   for update;

  if v_row.request_hash <> p_request_hash then
    return query select 'mismatch'::text, null::integer, null::jsonb;
    return;
  end if;

  if v_row.state = 'completed' then
    return query select 'replay'::text, v_row.status, v_row.body;
    return;
  end if;

  return query select 'in_progress'::text, null::integer, null::jsonb;
end;
$$;

-- Grant execute to the roles used by the Supabase client / service role.
do $$
declare
  r record;
begin
  for r in select rolname from pg_roles where rolname in ('anon', 'authenticated', 'service_role') loop
    execute format('grant execute on function hours_is_callable(timestamptz) to %I', r.rolname);
    execute format('grant execute on function next_callable_at(timestamptz) to %I', r.rolname);
    execute format('grant execute on function reserve_minutes(uuid, integer) to %I', r.rolname);
    execute format('grant execute on function take_call_slot(uuid) to %I', r.rolname);
    execute format('grant execute on function claim_next_lead(uuid, timestamptz) to %I', r.rolname);
    execute format('grant execute on function settle_call(uuid, text, integer, text, timestamptz) to %I', r.rolname);
    execute format('grant execute on function release_failed_dial(uuid) to %I', r.rolname);
    execute format('grant execute on function sweep_stuck_calls(timestamptz) to %I', r.rolname);
    execute format('grant execute on function begin_idempotent(uuid, text, text) to %I', r.rolname);
  end loop;
end;
$$;
