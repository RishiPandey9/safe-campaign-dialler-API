-- These privileged functions are for trusted server-side connections only.
revoke execute on function reserve_minutes(uuid, integer) from public;
revoke execute on function take_call_slot(uuid) from public;
revoke execute on function claim_next_lead(uuid, timestamptz) from public;
revoke execute on function settle_call(uuid, text, integer, text, timestamptz) from public;
revoke execute on function release_failed_dial(uuid) from public;
revoke execute on function sweep_stuck_calls(timestamptz, uuid) from public;
revoke execute on function begin_idempotent(uuid, text, text) from public;
revoke execute on function hours_is_callable(timestamptz) from public;
revoke execute on function next_callable_at(timestamptz) from public;

do $$
declare
  role_name text;
  function_signature text;
  function_signatures text[] := array[
    'reserve_minutes(uuid, integer)',
    'take_call_slot(uuid)',
    'claim_next_lead(uuid, timestamptz)',
    'settle_call(uuid, text, integer, text, timestamptz)',
    'release_failed_dial(uuid)',
    'sweep_stuck_calls(timestamptz, uuid)',
    'begin_idempotent(uuid, text, text)',
    'hours_is_callable(timestamptz)',
    'next_callable_at(timestamptz)'
  ];
begin
  foreach role_name in array array['anon', 'authenticated'] loop
    if exists (select 1 from pg_roles where rolname = role_name) then
      foreach function_signature in array function_signatures loop
        execute format('revoke execute on function %s from %I', function_signature, role_name);
      end loop;
    end if;
  end loop;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    foreach function_signature in array function_signatures loop
      execute format('grant execute on function %s to service_role', function_signature);
    end loop;
  end if;
end;
$$;
