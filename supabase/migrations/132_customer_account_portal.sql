-- Optional customer account page: phone OTP, own balance and statement.
-- Off by default. Companies turn it on in Settings → Company profile.

alter table public.tenants
  add column if not exists customer_account_enabled boolean not null default false;

create table if not exists public.customer_account_otps (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants (id) on delete cascade,
  phone_normalized text not null,
  code_hash text not null,
  attempts int not null default 0,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists customer_account_otps_lookup_idx
  on public.customer_account_otps (tenant_id, phone_normalized, created_at desc);

create table if not exists public.customer_account_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants (id) on delete cascade,
  customer_id text not null,
  phone_normalized text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists customer_account_sessions_token_idx
  on public.customer_account_sessions (token_hash);

create table if not exists public.customer_account_choices (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants (id) on delete cascade,
  phone_normalized text not null,
  token_hash text not null unique,
  customer_ids text[] not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

alter table public.customer_account_otps enable row level security;
alter table public.customer_account_sessions enable row level security;
alter table public.customer_account_choices enable row level security;
