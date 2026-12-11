-- Home Susu: independent tenant product (ROSCA groups). Off-ledger register.

alter table public.tenant_modules
  drop constraint if exists tenant_modules_module_key_check;

alter table public.tenant_modules
  add constraint tenant_modules_module_key_check check (
    module_key in (
      'banking',
      'susu_management',
      'loans_credit',
      'treasury',
      'investment_management',
      'home_susu'
    )
  );

create table if not exists public.home_susu_groups (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  branch_id text not null,
  name text not null,
  contribution_amount numeric(16, 2) not null check (contribution_amount > 0),
  frequency text not null check (frequency in ('daily', 'weekly', 'monthly')),
  meeting_day text,
  start_date date,
  wait_for_all_paid boolean not null default true,
  sms_enabled boolean not null default true,
  status text not null default 'draft'
    check (status in ('draft', 'recruiting', 'active', 'completed', 'cancelled')),
  current_cycle_number integer not null default 0 check (current_cycle_number >= 0),
  leader_user_id text not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists home_susu_groups_tenant_idx
  on public.home_susu_groups (tenant_id, status, created_at desc);
create index if not exists home_susu_groups_leader_idx
  on public.home_susu_groups (tenant_id, leader_user_id);
create index if not exists home_susu_groups_branch_idx
  on public.home_susu_groups (tenant_id, branch_id);

create table if not exists public.home_susu_members (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  group_id uuid not null references public.home_susu_groups (id) on delete cascade,
  full_name text not null,
  phone text not null,
  phone_key text not null,
  position integer not null check (position > 0),
  access_token text not null,
  status text not null default 'active' check (status in ('active', 'left')),
  created_at timestamptz not null default now(),
  unique (group_id, phone_key),
  unique (group_id, position),
  unique (access_token)
);

create index if not exists home_susu_members_group_idx
  on public.home_susu_members (group_id, status, position);

create table if not exists public.home_susu_cycles (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  group_id uuid not null references public.home_susu_groups (id) on delete cascade,
  cycle_number integer not null check (cycle_number > 0),
  member_count_snapshot integer not null check (member_count_snapshot > 0),
  contribution_amount_snapshot numeric(16, 2) not null check (contribution_amount_snapshot > 0),
  expected_pot numeric(16, 2) not null check (expected_pot > 0),
  status text not null default 'collecting'
    check (status in ('collecting', 'ready_to_payout', 'paid', 'cancelled')),
  payout_member_id uuid references public.home_susu_members (id),
  payout_recorded_at timestamptz,
  payout_override boolean not null default false,
  payout_override_reason text,
  started_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (group_id, cycle_number)
);

create index if not exists home_susu_cycles_group_idx
  on public.home_susu_cycles (group_id, cycle_number desc);

create table if not exists public.home_susu_contributions (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  cycle_id uuid not null references public.home_susu_cycles (id) on delete cascade,
  member_id uuid not null references public.home_susu_members (id),
  amount numeric(16, 2) not null check (amount > 0),
  collected_at timestamptz not null default now(),
  collected_by text not null,
  note text,
  unique (cycle_id, member_id)
);

create index if not exists home_susu_contributions_cycle_idx
  on public.home_susu_contributions (cycle_id);

create table if not exists public.home_susu_audit (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  group_id uuid not null references public.home_susu_groups (id) on delete cascade,
  cycle_id uuid,
  actor_user_id text not null,
  action text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists home_susu_audit_group_idx
  on public.home_susu_audit (group_id, created_at desc);

comment on table public.home_susu_groups is
  'Home Susu ROSCA groups. Off-ledger: no till or customer passbook posting.';

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'sms_outbox'
  ) then
    alter table public.sms_outbox drop constraint if exists sms_outbox_event_type_check;
    alter table public.sms_outbox
      add constraint sms_outbox_event_type_check
      check (event_type in (
        'deposit',
        'withdrawal',
        'daily_susu',
        'account_opened',
        'owner_alert',
        'home_susu_invite',
        'home_susu_contribution',
        'home_susu_payout',
        'home_susu_cycle',
        'test'
      ));
  end if;
end $$;
