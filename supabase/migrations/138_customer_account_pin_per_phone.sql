-- One customer-app PIN per phone. Susu, Savings, and Meba Daakye share lock, recovery, and office reset.

with ranked as (
  select
    tenant_id,
    customer_id,
    phone_normalized,
    row_number() over (
      partition by tenant_id, phone_normalized
      order by
        case when security_question is not null and security_answer_hash is not null then 0 else 1 end,
        updated_at desc,
        customer_id
    ) as keep_rank
  from public.customer_account_pins
)
delete from public.customer_account_pins pins
using ranked
where pins.tenant_id = ranked.tenant_id
  and pins.customer_id = ranked.customer_id
  and ranked.keep_rank > 1;

create unique index if not exists customer_account_pins_phone_uidx
  on public.customer_account_pins (tenant_id, phone_normalized);
