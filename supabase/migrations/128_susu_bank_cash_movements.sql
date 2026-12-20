-- One cash-to-bank and cash-from-bank row per branch day.
-- Branch full cash still uses the same amounts saved on the closing record.

create table if not exists public.susu_bank_cash_movements (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  branch_id text not null,
  business_date date not null,
  direction text not null check (direction in ('to_bank', 'from_bank')),
  amount numeric(14, 2) not null default 0,
  recorded_by_user_id text,
  updated_at timestamptz not null default now(),
  unique (tenant_id, branch_id, business_date, direction)
);

create index if not exists idx_susu_bank_cash_movements_branch_date
  on public.susu_bank_cash_movements (tenant_id, branch_id, business_date, id);

comment on table public.susu_bank_cash_movements is
  'Cash moved between the branch safe and the bank. Totals match the closing worksheet; this table avoids rereading every past closing row.';

alter table public.susu_bank_cash_movements enable row level security;
