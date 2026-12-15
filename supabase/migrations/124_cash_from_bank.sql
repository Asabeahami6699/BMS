-- Cash brought back from the bank into the branch safe (Susu worksheet only).

alter table public.susu_daily_closing_records
  add column if not exists cash_from_bank numeric(14, 2) not null default 0;

comment on column public.susu_daily_closing_records.cash_from_bank is
  'Cash withdrawn from the bank back into the vault for the day. Increases the safe and reduces cash still at the bank. The customer payout is recorded separately.';
