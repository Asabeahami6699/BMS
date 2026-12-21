-- Compressed JPEG copies of customer filled registration forms.
-- List queries read metadata only; the image is fetched when viewing, downloading, or printing.

create table if not exists public.customer_form_scans (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  customer_id text not null,
  branch_id text,
  page_number integer not null default 1,
  mime_type text not null default 'image/jpeg',
  image_jpeg text not null,
  byte_size integer not null default 0,
  width integer,
  height integer,
  captured_by_user_id text,
  created_at timestamptz not null default now()
);

create index if not exists idx_customer_form_scans_customer
  on public.customer_form_scans (tenant_id, customer_id, created_at, id);

create index if not exists idx_customer_form_scans_branch
  on public.customer_form_scans (tenant_id, branch_id, created_at, id);

comment on table public.customer_form_scans is
  'Lightweight JPEG scans of customer filled forms. Images stay off customer list payloads.';

alter table public.customer_form_scans enable row level security;

do $$
begin
  alter table public.customer_form_scans replica identity full;
  alter publication supabase_realtime add table public.customer_form_scans;
exception
  when duplicate_object then
    null;
  when undefined_object then
    null;
end $$;
