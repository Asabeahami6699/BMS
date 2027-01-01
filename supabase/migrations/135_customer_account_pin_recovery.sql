-- Customer PIN recovery: 3 wrong tries lock the account.
-- A hashed security question can unlock it. Otherwise staff reset the PIN in the office.

alter table public.customer_account_pins
  add column if not exists security_question text,
  add column if not exists security_answer_hash text,
  add column if not exists security_failed_attempts int not null default 0,
  add column if not exists locked boolean not null default false;

update public.customer_account_pins
set locked = true
where locked_until is not null
  and locked_until > now();
