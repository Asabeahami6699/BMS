-- Staff customer file watches PIN lock changes for office reset confirmation.

do $$
begin
  alter table public.customer_account_pins replica identity full;
  alter publication supabase_realtime add table public.customer_account_pins;
exception
  when duplicate_object then
    null;
  when undefined_object then
    null;
end $$;
