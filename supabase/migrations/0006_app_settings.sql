create table if not exists app_settings (
  id boolean primary key default true check (id),
  reserve_minutes integer not null check (reserve_minutes > 0),
  call_timeout_minutes integer not null check (call_timeout_minutes > 0),
  idempotency_ttl_hours integer not null check (idempotency_ttl_hours > 0)
);

insert into app_settings (id, reserve_minutes, call_timeout_minutes, idempotency_ttl_hours)
values (true, 3, 10, 24)
on conflict (id) do nothing;

alter table app_settings enable row level security;
revoke all on table app_settings from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on table app_settings from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on table app_settings from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select on table app_settings to service_role';
  end if;
end;
$$;
