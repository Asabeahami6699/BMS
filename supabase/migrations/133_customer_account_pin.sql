-- Customer privacy PIN: OTP still signs in. The 6-digit PIN only reveals balances.
-- Home balance unlock lasts 30 seconds. Statement, passbook, and download last 5 minutes.

create table if not exists public.customer_account_pins (
  tenant_id text not null references public.tenants (id) on delete cascade,
  phone_normalized text not null,
  pin_hash text not null,
  failed_attempts int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, phone_normalized)
);

alter table public.customer_account_sessions
  add column if not exists balance_unlocked_until timestamptz,
  add column if not exists amounts_unlocked_until timestamptz;

alter table public.customer_account_pins enable row level security;
