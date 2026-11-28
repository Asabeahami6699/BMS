-- Per-tenant daily automatic system lock schedule (locks at a specific time every day and reopens automatically).

create table if not exists public.tenant_system_lock_schedules (
  tenant_id text primary key,
  enabled boolean not null default false,
  lock_time text not null default '18:00' check (lock_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  unlock_time text not null default '07:00' check (unlock_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  timezone text not null default 'Africa/Accra',
  days_of_week integer[] not null default '{0,1,2,3,4,5,6}',
  title text not null default 'After-Hours System Lock',
  message text not null default 'The workspace is automatically locked outside business hours and will reopen at the scheduled time.',
  override_unlocked_until timestamptz null,
  updated_by_user_id text null,
  updated_by_name text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint tenant_system_lock_schedules_times_diff check (lock_time <> unlock_time)
);

alter table public.tenant_system_lock_schedules enable row level security;

drop policy if exists tenant_system_lock_schedules_select on public.tenant_system_lock_schedules;
create policy tenant_system_lock_schedules_select on public.tenant_system_lock_schedules
for select using (
  tenant_id = public.jwt_tenant_id()
);

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'tenant_system_lock_schedules'
    ) then
      alter publication supabase_realtime add table public.tenant_system_lock_schedules;
    end if;
  end if;
exception when others then
  null;
end $$;
