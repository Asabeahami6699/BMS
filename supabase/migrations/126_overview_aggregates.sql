-- Overview and report totals are summed in the database.
-- The page receives the totals. It does not download the ledger.
-- Rules match the overview: every customer cash row, plus a retained opening fee,
-- excluding reversed collections and book entries.

create or replace function public.susu_overview_aggregates(
  p_tenant_id text,
  p_scope_branch text default null,
  p_filter_branch text default null,
  p_from date default null,
  p_to date default null
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with cash_rows as (
    select
      t.field_agent_id,
      t.transaction_branch_id,
      t.type,
      t.reversed_at,
      (t.created_at at time zone 'UTC')::date as business_date,
      round(
        (
          t.amount + coalesce(
            nullif(
              replace(
                substring(t.notes from 'Opening fee GHS[[:space:]]+([0-9,]+(?:\.[0-9]+)?)[[:space:]]+retained from collection'),
                ',',
                ''
              ),
              ''
            )::numeric,
            0
          )
        )::numeric,
        2
      ) as cash
    from public.customer_transactions t
    where t.tenant_id = p_tenant_id
      and (nullif(p_scope_branch, '') is null or t.transaction_branch_id::text = p_scope_branch)
      and (nullif(p_filter_branch, '') is null or t.transaction_branch_id::text = p_filter_branch)
      and (p_from is null or (t.created_at at time zone 'UTC')::date >= p_from)
      and (p_to is null or (t.created_at at time zone 'UTC')::date <= p_to)
      and t.type <> 'susu_reversal'
      and not (t.type = 'daily_susu' and t.reversed_at is not null)
      and coalesce(t.notes, '') not like '%susu_comm_tx:%'
      and coalesce(t.notes, '') not ilike '%susu_comm_refund:%'
      and coalesce(t.notes, '') not ilike '%[opening-balance]%'
      and coalesce(t.notes, '') not ilike '%sms_charge:%'
      and coalesce(t.notes, '') not ilike '%loan_disburse:%'
      and coalesce(t.notes, '') not ilike '%loan_repay:%'
      and coalesce(t.notes, '') not ilike '%loan_repay_reverse:%'
  ),
  summary as (
    select
      count(*)::int as total_transactions,
      coalesce(sum(cash) filter (where type = 'deposit'), 0) as total_deposits,
      coalesce(sum(cash) filter (where type = 'withdrawal'), 0) as total_withdrawals,
      coalesce(sum(cash) filter (where type = 'daily_susu'), 0) as total_daily_susu
    from cash_rows
  ),
  agents as (
    select
      coalesce(field_agent_id, '') as field_agent_id,
      coalesce(sum(cash) filter (where type in ('deposit', 'daily_susu')), 0) as total_collections,
      count(*) filter (where type = 'daily_susu')::int as daily_susu_count,
      count(*) filter (where type = 'deposit')::int as deposit_count,
      count(*) filter (where type = 'withdrawal')::int as withdrawal_count,
      coalesce(sum(cash) filter (where type = 'daily_susu'), 0) as daily_susu_amount,
      coalesce(sum(cash) filter (where type = 'deposit'), 0) as deposit_amount,
      coalesce(sum(cash) filter (where type = 'withdrawal'), 0) as withdrawal_amount
    from cash_rows
    group by coalesce(field_agent_id, '')
  ),
  branches as (
    select
      transaction_branch_id::text as branch_id,
      coalesce(sum(cash), 0) as total_amount,
      count(*)::int as transaction_count,
      coalesce(sum(cash) filter (where type = 'deposit'), 0) as deposit_amount,
      coalesce(sum(cash) filter (where type = 'withdrawal'), 0) as withdrawal_amount,
      coalesce(sum(cash) filter (where type = 'daily_susu'), 0) as daily_susu_amount
    from cash_rows
    group by transaction_branch_id
  ),
  trend as (
    select
      business_date,
      coalesce(sum(cash) filter (where type = 'deposit'), 0) as deposits,
      coalesce(sum(cash) filter (where type = 'withdrawal'), 0) as withdrawals,
      coalesce(sum(cash) filter (where type = 'daily_susu'), 0) as daily_susu,
      count(*)::int as transaction_count
    from cash_rows
    group by business_date
  )
  select jsonb_build_object(
    'summary', (
      select jsonb_build_object(
        'totalTransactions', total_transactions,
        'totalDeposits', total_deposits,
        'totalWithdrawals', total_withdrawals,
        'totalDailySusu', total_daily_susu
      )
      from summary
    ),
    'agents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'fieldAgentId', field_agent_id,
        'totalCollections', total_collections,
        'dailySusuCount', daily_susu_count,
        'depositCount', deposit_count,
        'withdrawalCount', withdrawal_count,
        'dailySusuAmount', daily_susu_amount,
        'depositAmount', deposit_amount,
        'withdrawalAmount', withdrawal_amount
      ) order by total_collections desc)
      from agents
    ), '[]'::jsonb),
    'branches', coalesce((
      select jsonb_agg(jsonb_build_object(
        'branchId', branch_id,
        'totalAmount', total_amount,
        'transactionCount', transaction_count,
        'depositAmount', deposit_amount,
        'withdrawalAmount', withdrawal_amount,
        'dailySusuAmount', daily_susu_amount
      ) order by total_amount desc)
      from branches
    ), '[]'::jsonb),
    'trend', coalesce((
      select jsonb_agg(jsonb_build_object(
        'date', business_date,
        'deposits', deposits,
        'withdrawals', withdrawals,
        'dailySusu', daily_susu,
        'transactionCount', transaction_count,
        'net', deposits + daily_susu - withdrawals
      ) order by business_date)
      from trend
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.susu_overview_aggregates(text, text, text, date, date) from public;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.susu_overview_aggregates(text, text, text, date, date) to service_role;
  end if;
end $$;
