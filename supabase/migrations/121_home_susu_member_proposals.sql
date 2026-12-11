-- Collector-submitted Home Susu members. Admin approves before they join a group.

create table if not exists public.home_susu_member_proposals (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  group_id uuid not null references public.home_susu_groups (id) on delete cascade,
  full_name text not null,
  phone text not null,
  phone_key text not null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected')),
  submitted_by text not null,
  submitted_at timestamptz not null default now(),
  reviewed_by text,
  reviewed_at timestamptz,
  review_note text,
  member_id uuid references public.home_susu_members (id),
  created_at timestamptz not null default now()
);

create unique index if not exists home_susu_member_proposals_pending_phone_idx
  on public.home_susu_member_proposals (group_id, phone_key)
  where status = 'pending';

create index if not exists home_susu_member_proposals_tenant_idx
  on public.home_susu_member_proposals (tenant_id, status, submitted_at desc);

create index if not exists home_susu_member_proposals_collector_idx
  on public.home_susu_member_proposals (tenant_id, submitted_by, submitted_at desc);

comment on table public.home_susu_member_proposals is
  'Home Susu member registrations from collectors. Not group members until admin approves.';

do $$
begin
  begin
    alter publication supabase_realtime add table public.home_susu_member_proposals;
  exception
    when duplicate_object then null;
  end;
end $$;

alter table public.home_susu_member_proposals replica identity full;
