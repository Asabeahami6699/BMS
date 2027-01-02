-- Customers can cancel a waiting customer-app withdrawal before the office approves it.

alter table public.customer_balance_disclosures
  drop constraint if exists customer_balance_disclosures_status_check;

alter table public.customer_balance_disclosures
  add constraint customer_balance_disclosures_status_check
  check (
    status in (
      'pending',
      'cs_approved',
      'bank_executed',
      'completed',
      'approved',
      'rejected',
      'expired',
      'cancelled'
    )
  );
