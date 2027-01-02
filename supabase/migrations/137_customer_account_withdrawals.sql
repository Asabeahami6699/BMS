-- Optional customer-app withdrawals: request and approve, PIN confirm, no auto payout.
-- Off by default. Companies turn it on in Settings → Company profile.

alter table public.tenants
  add column if not exists customer_withdrawal_enabled boolean not null default false;

alter table public.customer_balance_disclosures
  add column if not exists request_source text not null default 'field_agent';

alter table public.customer_balance_disclosures
  add column if not exists momo_network text;

create table if not exists public.customer_account_notifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants (id) on delete cascade,
  customer_id text not null,
  kind text not null,
  title text not null,
  body text not null,
  withdrawal_id text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists customer_account_notifications_customer_idx
  on public.customer_account_notifications (tenant_id, customer_id, created_at desc);

alter table public.customer_account_notifications enable row level security;

do $$
begin
  alter table public.customer_account_notifications replica identity full;
  alter publication supabase_realtime add table public.customer_account_notifications;
exception
  when duplicate_object then
    null;
  when undefined_object then
    null;
end $$;

do $$
begin
  alter table public.customer_balance_disclosures replica identity full;
  alter publication supabase_realtime add table public.customer_balance_disclosures;
exception
  when duplicate_object then
    null;
  when undefined_object then
    null;
end $$;
