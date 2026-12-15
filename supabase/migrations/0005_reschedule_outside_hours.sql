create or replace function reschedule_outside_hours(p_ws uuid, p_now timestamptz)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  affected integer;
begin
  update leads l
     set next_attempt_at = next_callable_at(p_now),
         updated_at = p_now
    from campaigns c
   where c.id = l.campaign_id
     and c.workspace_id = p_ws
     and c.status = 'running'
     and l.status in ('queued', 'retry_scheduled')
     and l.next_attempt_at <= p_now;

  get diagnostics affected = row_count;
  return affected;
end;
$$;

revoke execute on function reschedule_outside_hours(uuid, timestamptz) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function reschedule_outside_hours(uuid, timestamptz) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke execute on function reschedule_outside_hours(uuid, timestamptz) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function reschedule_outside_hours(uuid, timestamptz) to service_role';
  end if;
end;
$$;
