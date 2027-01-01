-- Each customer account on a phone keeps its own privacy PIN.
-- OTP still signs in with the phone. Switching accounts re-locks balances.

alter table public.customer_account_pins
  add column if not exists customer_id text;

-- Old rows were keyed by phone only, so they cannot be assigned safely to one account.
delete from public.customer_account_pins
where customer_id is null or btrim(customer_id) = '';

alter table public.customer_account_pins
  drop constraint if exists customer_account_pins_pkey;

alter table public.customer_account_pins
  alter column customer_id set not null;

alter table public.customer_account_pins
  add primary key (tenant_id, customer_id);

create index if not exists customer_account_pins_phone_idx
  on public.customer_account_pins (tenant_id, phone_normalized);
