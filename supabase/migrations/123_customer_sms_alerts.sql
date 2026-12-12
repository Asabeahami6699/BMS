-- Per-customer SMS preference. Off skips alerts and the monthly SMS fee.
-- Default on so existing customers keep receiving SMS until an admin turns it off.

alter table public.customers
  add column if not exists sms_alerts_enabled boolean not null default true;

comment on column public.customers.sms_alerts_enabled is
  'When false, this customer receives no SMS and is skipped by the monthly SMS charge. Does not change the ledger.';
