-- Track physical cash custody for Savings initial deposits approved from field registrations
-- ("office" = already at office safe/vault, "field_agent" = still with mobilizer, expected at call-over)
-- and allow Admin to reverse a same-day erroneous Savings initial deposit atomically.

alter table public.customers
  add column if not exists initial_deposit_cash_holder text,
  add column if not exists initial_deposit_settled_batch_id uuid references public.field_agent_collection_batches(id) on delete set null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'customers_initial_deposit_cash_holder_check'
      and conrelid = 'public.customers'::regclass
  ) then
    alter table public.customers
      add constraint customers_initial_deposit_cash_holder_check
      check (
        initial_deposit_cash_holder is null
        or initial_deposit_cash_holder in ('office', 'field_agent')
      );
  end if;
end $$;

create index if not exists idx_customers_initial_deposit_custody
  on public.customers (tenant_id, assigned_field_agent_id, initial_deposit_credited_at desc)
  where initial_deposit_amount > 0 and initial_deposit_credited_at is not null;

comment on column public.customers.initial_deposit_cash_holder is
  'Physical custody of Savings initial deposit on approval: office (cash already at office vault) or field_agent (cash still with mobilizer, added to expected cash handover on call-over).';
comment on column public.customers.initial_deposit_settled_batch_id is
  'Collection batch on which a field_agent-held Savings initial deposit was accounted for during call-over handover.';

create or replace function public.reverse_susu_collection_atomic(
  p_reversal_id uuid,
  p_tenant_id text,
  p_original_id uuid,
  p_actor_user_id text,
  p_actor_role text,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_tx public.customer_transactions%rowtype;
  v_customer_id uuid;
  v_locked numeric;
  v_balance numeric;
  v_next numeric;
  v_customer_name text;
  v_account text;
  v_reason text;
  v_is_savings_initial boolean := false;
begin
  v_reason := trim(coalesce(p_reason, ''));
  if length(v_reason) < 3 then
    raise exception 'Enter a reversal reason (at least 3 characters)';
  end if;

  select *
  into v_tx
  from public.customer_transactions
  where id = p_original_id and tenant_id = p_tenant_id
  for update;

  if v_tx.id is null then
    raise exception 'Transaction not found';
  end if;

  if v_tx.reverses_transaction_id is not null then
    raise exception 'A reversal record cannot be reversed';
  end if;

  v_is_savings_initial :=
    v_tx.type = 'deposit'
    and lower(coalesce(v_tx.notes, '')) like 'savings initial deposit%';

  if v_tx.type <> 'daily_susu' then
    if not (v_is_savings_initial and p_actor_role = 'admin') then
      raise exception 'Only a posted susu collection can be reversed (Admins may also reverse a same-day Savings initial deposit)';
    end if;
    if (v_tx.created_at at time zone 'utc')::date <> (now() at time zone 'utc')::date then
      raise exception 'Erroneous Savings initial deposits can only be reversed on the same business day';
    end if;
  end if;

  if v_tx.reversed_at is not null or v_tx.reversed_by_transaction_id is not null then
    raise exception 'This transaction has already been reversed';
  end if;

  if v_tx.execution_status is not null and v_tx.execution_status <> 'completed' then
    raise exception 'Only a completed transaction can be reversed';
  end if;

  select id, coalesce(locked_balance, 0), full_name, account_number
  into v_customer_id, v_locked, v_customer_name, v_account
  from public.customers
  where id = v_tx.customer_id and tenant_id = p_tenant_id
  for update;

  if v_customer_id is null then
    raise exception 'Customer not found';
  end if;

  select coalesce(
    sum(case when entry_type = 'credit' then amount else -amount end),
    0
  )
  into v_balance
  from public.ledger_entries
  where tenant_id = p_tenant_id and customer_id = v_tx.customer_id;

  if v_is_savings_initial then
    if v_balance - v_tx.amount < 0 then
      raise exception 'Customer balance is not high enough to reverse this initial deposit';
    end if;
  else
    if v_balance - v_tx.amount < coalesce(v_locked, 0) then
      raise exception 'Customer balance is not high enough to reverse this collection';
    end if;
  end if;

  v_next := v_balance - v_tx.amount;

  insert into public.customer_transactions (
    id,
    tenant_id,
    customer_id,
    type,
    amount,
    transaction_branch_id,
    home_branch_id,
    recorded_by_user_id,
    field_agent_id,
    notes,
    reverses_transaction_id,
    reversal_reason,
    execution_status
  )
  values (
    p_reversal_id,
    p_tenant_id,
    v_tx.customer_id,
    'susu_reversal',
    v_tx.amount,
    v_tx.transaction_branch_id,
    v_tx.home_branch_id,
    p_actor_user_id,
    v_tx.field_agent_id,
    'Reversal of ' || v_tx.id::text || '. ' || v_reason,
    v_tx.id,
    v_reason,
    'completed'
  );

  insert into public.ledger_entries (
    tenant_id,
    customer_id,
    transaction_id,
    entry_type,
    amount,
    balance_after,
    transaction_branch_id
  )
  values (
    p_tenant_id,
    v_tx.customer_id,
    p_reversal_id,
    'debit',
    v_tx.amount,
    v_next,
    v_tx.transaction_branch_id
  );

  update public.customer_transactions
  set
    reversed_by_transaction_id = p_reversal_id,
    reversal_reason = v_reason,
    reversed_by_user_id = p_actor_user_id,
    reversed_at = now()
  where id = v_tx.id
    and tenant_id = p_tenant_id
    and reversed_at is null
    and reversed_by_transaction_id is null;

  if not found then
    raise exception 'This transaction has already been reversed';
  end if;

  if v_is_savings_initial then
    update public.customers
    set
      locked_balance = 0,
      initial_deposit_credited_at = null,
      initial_deposit_cash_holder = null,
      initial_deposit_settled_batch_id = null,
      savings_opening_fee_collected = false,
      savings_opening_fee_recovered = 0
    where id = v_tx.customer_id
      and tenant_id = p_tenant_id;
  end if;

  insert into public.audit_logs (
    tenant_id,
    actor_user_id,
    actor_role,
    method,
    path,
    status_code,
    branch_id,
    action,
    details
  )
  values (
    p_tenant_id,
    p_actor_user_id,
    p_actor_role,
    'POST',
    '/api/v1/transactions/' || v_tx.id::text || '/reverse',
    201,
    v_tx.transaction_branch_id,
    case when v_is_savings_initial then 'savings_initial_deposit_reversed' else 'susu_collection_reversed' end,
    jsonb_build_object(
      'reason', v_reason,
      'originalTransactionId', v_tx.id,
      'reversalTransactionId', p_reversal_id,
      'originalType', v_tx.type,
      'amount', v_tx.amount,
      'customerId', v_tx.customer_id,
      'customerName', v_customer_name,
      'accountNumber', v_account,
      'branchId', v_tx.transaction_branch_id
    )
  );

  return jsonb_build_object(
    'reversalId', p_reversal_id,
    'originalId', v_tx.id,
    'amount', v_tx.amount,
    'balanceAfter', v_next,
    'customerName', v_customer_name,
    'accountNumber', v_account
  );
end;
$$;

revoke all on function public.reverse_susu_collection_atomic(uuid, text, uuid, text, text, text) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.reverse_susu_collection_atomic(uuid, text, uuid, text, text, text) to service_role;
  end if;
end $$;
