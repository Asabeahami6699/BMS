-- Saved classification for Susu cash rows.
-- Older rows keep working from the note text until these columns are filled.

alter table public.customer_transactions
  add column if not exists collection_batch_id uuid,
  add column if not exists retained_opening_fee numeric(14, 2),
  add column if not exists system_entry_kind text;

comment on column public.customer_transactions.collection_batch_id is
  'Field collection batch that posted this row, when the collection came from a batch.';
comment on column public.customer_transactions.retained_opening_fee is
  'Opening fee kept from the collection. Overview cash adds this to the credited amount.';
comment on column public.customer_transactions.system_entry_kind is
  'Book entry kind (commission, SMS, opening balance, loan bridge). These rows are not branch cash.';

create index if not exists idx_customer_tx_collection_batch
  on public.customer_transactions (tenant_id, collection_batch_id)
  where collection_batch_id is not null;

create index if not exists idx_customer_tx_system_entry_kind
  on public.customer_transactions (tenant_id, system_entry_kind)
  where system_entry_kind is not null;
