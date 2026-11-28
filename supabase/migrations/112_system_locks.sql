-- System Maintenance Lock for Super Admin (all tenants or specific tenant) and Company Admin (own tenant only).

create table if not exists public.system_locks (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('platform_all', 'platform_tenant', 'tenant')),
  tenant_id text null,
  tenant_name text null,
  title text not null default 'System Maintenance',
  message text not null,
  is_active boolean not null default true,
  starts_at timestamptz not null default now(),
  expires_at timestamptz null,
  duration_minutes integer null check (duration_minutes is null or duration_minutes > 0),
  locked_by_user_id text not null,
  locked_by_name text null,
  unlocked_by_user_id text null,
  unlocked_by_name text null,
  unlocked_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint system_locks_scope_tenant_check check (
    (scope = 'platform_all' and tenant_id is null) or
    (scope in ('platform_tenant', 'tenant') and tenant_id is not null and length(trim(tenant_id)) > 0)
  )
);

create index if not exists idx_system_locks_active_platform
  on public.system_locks (scope, is_active, expires_at)
  where scope = 'platform_all';

create index if not exists idx_system_locks_active_tenant
  on public.system_locks (tenant_id, is_active, expires_at)
  where tenant_id is not null;

alter table public.system_locks enable row level security;

drop policy if exists system_locks_select on public.system_locks;
create policy system_locks_select on public.system_locks
for select using (
  scope = 'platform_all'
  or tenant_id = public.jwt_tenant_id()
);

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'system_locks'
    ) then
      alter publication supabase_realtime add table public.system_locks;
    end if;
  end if;
exception when others then
  null;
end $$;
