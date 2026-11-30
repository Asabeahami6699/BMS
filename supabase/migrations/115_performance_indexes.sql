-- Composite performance indexes for high-traffic tenant list, branch counter,
-- vault reconciliation, auth lookup, and batched loan reserve queries.

create index if not exists idx_customers_tenant_created_at
  on public.customers (tenant_id, created_at desc);

create index if not exists idx_customers_tenant_branch_created_at
  on public.customers (tenant_id, home_branch_id, created_at desc);

create index if not exists idx_customer_tx_tenant_created_at
  on public.customer_transactions (tenant_id, created_at desc);

create index if not exists idx_customer_tx_tenant_branch_created_at
  on public.customer_transactions (tenant_id, transaction_branch_id, created_at desc);

create index if not exists idx_customer_tx_tenant_customer_created_at
  on public.customer_transactions (tenant_id, customer_id, created_at desc);

create index if not exists idx_ledger_entries_tenant_customer_created_at
  on public.ledger_entries (tenant_id, customer_id, created_at desc);

create index if not exists idx_users_auth_user_id
  on public.users (auth_user_id);

create index if not exists idx_users_tenant_role
  on public.users (tenant_id, role);

do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'loan_applications'
  ) then
    create index if not exists idx_loan_apps_tenant_customer_status
      on public.loan_applications (tenant_id, customer_id, status);
  end if;

  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'loan_repayment_schedule'
  ) then
    create index if not exists idx_loan_schedule_tenant_loan_inst
      on public.loan_repayment_schedule (tenant_id, loan_id, installment_number);
  end if;
end $$;
