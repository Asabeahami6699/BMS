-- Meba Daakye child savings (guardian/controller, cadence, target, maturity, transition).
-- JSON on customers avoids extra joins on collect/teller and leaves the Susu passbook unused.

alter table if exists public.customers
  add column if not exists meba_daakye jsonb;

comment on column public.customers.meba_daakye is
  'Meba Daakye payload: child plan, controller/guardian, withdrawal snapshot, age-18 transition.';
