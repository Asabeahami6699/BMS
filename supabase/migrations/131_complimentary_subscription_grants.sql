-- Super-admin complimentary grants: 6 months or 1 year of full product access.

alter table public.subscription_plans
  add column if not exists period_months int,
  add column if not exists admin_only boolean not null default false;

update public.subscription_plans
set period_months = case
  when interval = 'year' then 12
  else 1
end
where period_months is null;

insert into public.subscription_plans (
  id, name, description, interval, price_ghs, setup_fee_ghs, package_tier,
  modules, addons, feature_bullets,
  max_branches, max_staff, max_field_agents, max_active_customers,
  is_custom, is_active, sort_order, period_months, admin_only
)
values
  (
    'pkg-complimentary-6m',
    'Complimentary 6 months',
    'Super-admin grant: six months of full AABanker access with every product and add-on. No package or setup fee during the grant.',
    'month',
    0.00,
    0.00,
    'complimentary',
    array[
      'susu_management', 'banking', 'loans_credit', 'treasury',
      'investment_management', 'home_susu'
    ],
    array[
      'email_notifications', 'sms_notifications', 'multi_branch', 'mobile_money',
      'advanced_analytics', 'api_access', 'bulk_import', 'custom_branding'
    ],
    array[
      'Full product suite for 6 months',
      'All add-ons enabled',
      'No branch, staff, agent, or customer capacity cap',
      'Only platform super admin can grant this access',
      'SMS usage is billed separately when messages are sent'
    ],
    null, null, null, null,
    false, true, 1, 6, true
  ),
  (
    'pkg-complimentary-1y',
    'Complimentary 1 year',
    'Super-admin grant: one year of full AABanker access with every product and add-on. No package or setup fee during the grant.',
    'year',
    0.00,
    0.00,
    'complimentary',
    array[
      'susu_management', 'banking', 'loans_credit', 'treasury',
      'investment_management', 'home_susu'
    ],
    array[
      'email_notifications', 'sms_notifications', 'multi_branch', 'mobile_money',
      'advanced_analytics', 'api_access', 'bulk_import', 'custom_branding'
    ],
    array[
      'Full product suite for 1 year',
      'All add-ons enabled',
      'No branch, staff, agent, or customer capacity cap',
      'Only platform super admin can grant this access',
      'SMS usage is billed separately when messages are sent'
    ],
    null, null, null, null,
    false, true, 2, 12, true
  )
on conflict (id) do update set
  name = excluded.name,
  description = excluded.description,
  interval = excluded.interval,
  price_ghs = excluded.price_ghs,
  setup_fee_ghs = excluded.setup_fee_ghs,
  package_tier = excluded.package_tier,
  modules = excluded.modules,
  addons = excluded.addons,
  feature_bullets = excluded.feature_bullets,
  max_branches = excluded.max_branches,
  max_staff = excluded.max_staff,
  max_field_agents = excluded.max_field_agents,
  max_active_customers = excluded.max_active_customers,
  is_custom = excluded.is_custom,
  is_active = excluded.is_active,
  sort_order = excluded.sort_order,
  period_months = excluded.period_months,
  admin_only = excluded.admin_only;
