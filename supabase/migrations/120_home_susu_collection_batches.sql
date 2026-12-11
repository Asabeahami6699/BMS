-- Home Susu collector rounds: draft ticks are submitted for admin review before they count as paid.

create table if not exists public.home_susu_collection_batches (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  group_id uuid not null references public.home_susu_groups (id) on delete cascade,
  cycle_id uuid not null references public.home_susu_cycles (id) on delete cascade,
  collector_user_id text not null,
  status text not null default 'submitted'
    check (status in ('submitted', 'posted', 'returned')),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by text,
  review_note text,
  created_at timestamptz not null default now()
);

create index if not exists home_susu_collection_batches_tenant_idx
  on public.home_susu_collection_batches (tenant_id, status, submitted_at desc);
create index if not exists home_susu_collection_batches_cycle_idx
  on public.home_susu_collection_batches (cycle_id, status);
create index if not exists home_susu_collection_batches_collector_idx
  on public.home_susu_collection_batches (tenant_id, collector_user_id, submitted_at desc);

create table if not exists public.home_susu_collection_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  batch_id uuid not null references public.home_susu_collection_batches (id) on delete cascade,
  member_id uuid not null references public.home_susu_members (id),
  amount numeric(16, 2) not null check (amount > 0),
  note text,
  unique (batch_id, member_id)
);

create index if not exists home_susu_collection_lines_batch_idx
  on public.home_susu_collection_lines (batch_id);

comment on table public.home_susu_collection_batches is
  'Collector Home Susu rounds waiting for admin post or return. Not cycle-paid until posted.';

do $$
begin
  begin
    alter publication supabase_realtime add table public.home_susu_collection_batches;
  exception
    when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.home_susu_collection_lines;
  exception
    when duplicate_object then null;
  end;
end $$;

alter table public.home_susu_collection_batches replica identity full;
alter table public.home_susu_collection_lines replica identity full;
