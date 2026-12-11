-- Tenant SMS setting for Home Susu cycle/invite/contribution/payout alerts.

alter table public.tenant_sms_settings
  add column if not exists notify_home_susu boolean not null default true;

comment on column public.tenant_sms_settings.notify_home_susu is
  'When true (and SMS add-on + master switch on), Home Susu groups may send member SMS.';
