-- Super-Admin-locked Owner Security Alert phone + Mobilizer Field Audits tracking.
-- 1. tenants.owner_alert_phone: editable ONLY by Platform Super Admin during onboarding or Edit profile.
--    Used for instant owner SMS alerts (owner drawings, capital voids, EOD vault totals, commission transfers)
--    that cannot be muted or redirected by a tenant admin or coordinator.
-- 2. sms_outbox.event_type: allow 'owner_alert'.
-- 3. mobilizer_field_audits: persisted joint coordinator-mobilizer field audit records so coordinators
--    receive weekly or monthly prompts for every overdue mobilizer and cannot skip or let anyone escape.

alter table public.tenants
  add column if not exists owner_alert_phone text;

comment on column public.tenants.owner_alert_phone is
  'Platform Super Admin only: business owner phone for instant high-risk financial SMS alerts.';

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'sms_outbox'
  ) then
    alter table public.sms_outbox drop constraint if exists sms_outbox_event_type_check;
    alter table public.sms_outbox
      add constraint sms_outbox_event_type_check
      check (event_type in ('deposit', 'withdrawal', 'daily_susu', 'account_opened', 'owner_alert', 'test'));
  end if;
end $$;

create table if not exists public.mobilizer_field_audits (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants(id) on delete cascade,
  branch_id uuid,
  agent_user_id text not null,
  coordinator_user_id text not null,
  audit_date date not null default current_date,
  customers_verified integer not null default 0 check (customers_verified >= 0),
  passbooks_checked integer not null default 0 check (passbooks_checked >= 0),
  discrepancy_found boolean not null default false,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists idx_mobilizer_field_audits_tenant_agent_date
  on public.mobilizer_field_audits (tenant_id, agent_user_id, audit_date desc, created_at desc);

create index if not exists idx_mobilizer_field_audits_tenant_branch_date
  on public.mobilizer_field_audits (tenant_id, branch_id, audit_date desc, created_at desc);

alter table public.mobilizer_field_audits enable row level security;

drop policy if exists mobilizer_field_audits_tenant_select on public.mobilizer_field_audits;
create policy mobilizer_field_audits_tenant_select on public.mobilizer_field_audits
  for select
  using (tenant_id = auth.jwt() ->> 'tenant_id');

drop policy if exists mobilizer_field_audits_tenant_insert on public.mobilizer_field_audits;
create policy mobilizer_field_audits_tenant_insert on public.mobilizer_field_audits
  for insert
  with check (tenant_id = auth.jwt() ->> 'tenant_id');

do $$
begin
  if exists (
    select 1 from pg_publication where pubname = 'supabase_realtime'
  ) and not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'mobilizer_field_audits'
  ) then
    alter publication supabase_realtime add table public.mobilizer_field_audits;
  end if;
end $$;
