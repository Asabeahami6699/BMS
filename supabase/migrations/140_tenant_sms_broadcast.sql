-- Admin broadcast SMS: one message to every customer phone for emergencies and festive days.

create table if not exists public.tenant_sms_broadcast_templates (
  tenant_id text not null references public.tenants (id) on delete cascade,
  topic text not null,
  body text not null,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (tenant_id, topic),
  constraint tenant_sms_broadcast_templates_topic_check
    check (topic in ('emergency', 'christmas', 'new_year', 'republic_day', 'company_anniversary'))
);

create table if not exists public.tenant_sms_broadcasts (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null references public.tenants (id) on delete cascade,
  topic text not null,
  body text not null,
  recipient_count int not null default 0,
  sent_count int not null default 0,
  failed_count int not null default 0,
  skipped_count int not null default 0,
  created_by text,
  created_at timestamptz not null default now(),
  constraint tenant_sms_broadcasts_topic_check
    check (topic in ('emergency', 'christmas', 'new_year', 'republic_day', 'company_anniversary'))
);

create index if not exists tenant_sms_broadcasts_tenant_created_idx
  on public.tenant_sms_broadcasts (tenant_id, created_at desc);

alter table public.tenant_sms_broadcast_templates enable row level security;
alter table public.tenant_sms_broadcasts enable row level security;

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'sms_outbox'
  ) then
    alter table public.sms_outbox drop constraint if exists sms_outbox_event_type_check;
    alter table public.sms_outbox
      add constraint sms_outbox_event_type_check
      check (event_type in (
        'deposit',
        'withdrawal',
        'daily_susu',
        'account_opened',
        'owner_alert',
        'home_susu_invite',
        'home_susu_contribution',
        'home_susu_payout',
        'home_susu_cycle',
        'broadcast',
        'test'
      ));
  end if;
end $$;
