-- Current Arkesel SMS bundle shared by every company.
-- Usage is counted from sms_outbox; this row records which bundle is being drawn down.

create table if not exists public.platform_sms_bundle (
  id text primary key default 'current',
  plan_id text not null,
  purchased_at timestamptz not null default now(),
  messages_purchased integer not null,
  amount_ghs numeric(10, 2) not null,
  expires_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by text,
  constraint platform_sms_bundle_singleton check (id = 'current'),
  constraint platform_sms_bundle_messages_check check (messages_purchased > 0),
  constraint platform_sms_bundle_amount_check check (amount_ghs > 0)
);

comment on table public.platform_sms_bundle is
  'The Arkesel SMS bundle currently shared by all companies. Super admin records each purchase.';

alter table public.platform_sms_bundle enable row level security;
