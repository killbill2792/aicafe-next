-- Disposable PostgreSQL test only.
create role authenticated nologin;
create role anon nologin;
create role service_role nologin bypassrls;
-- Stock PostgreSQL CI has no Supabase Vault extension. This test-only
-- contract double exercises the resolver, role DDL and grant boundaries;
-- it does not claim encryption-at-rest or actual Vault integration coverage.
create schema vault;
revoke all on schema vault from public;
create table vault.fixture_secrets (id uuid primary key default gen_random_uuid(), name text unique, secret text not null);
create view vault.decrypted_secrets as select id,name,secret as decrypted_secret from vault.fixture_secrets;
create function vault.create_secret(secret text, name text, description text default '', key_id uuid default null)
returns uuid language sql as $vault$ insert into vault.fixture_secrets(name,secret) values($2,$1) returning id $vault$;
revoke all on function vault.create_secret(text,text,text,uuid) from public;
create schema auth;
grant usage on schema auth to authenticated;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
$$;
create function auth.email() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.email', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email')
$$;
create table public.businesses (id uuid primary key default gen_random_uuid(), name text, timezone text default 'America/Los_Angeles', currency text default 'USD', is_demo boolean not null default false);
-- Supabase Auth's user table, as the staff directory and the admin page read it.
create table auth.users (id uuid primary key, email text, raw_app_meta_data jsonb, raw_user_meta_data jsonb not null default '{}');
-- Café access as production has it (it predates this repository's migrations).
create table public.free_access_codes (
  id uuid primary key default gen_random_uuid(), code_hash text not null unique check (code_hash ~ '^[a-f0-9]{64}$'), code_hint text not null,
  duration_months integer check (duration_months between 1 and 120), fixed_end_date date,
  max_cafes integer not null check (max_cafes between 1 and 100000), note text check (note is null or char_length(note) <= 500),
  active boolean not null default true, created_by uuid references auth.users(id) on delete set null, created_at timestamptz not null default now(),
  constraint free_access_codes_check check ((duration_months is not null) <> (fixed_end_date is not null))
);
create table public.cafe_access (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  mode text not null default 'grandfathered', code_id uuid references public.free_access_codes(id) on delete set null,
  access_end date, updated_at timestamptz not null default now(),
  constraint cafe_access_mode_check check (mode in ('grandfathered','code','paused')),
  constraint cafe_access_check check (mode <> 'code' or access_end is not null)
);
alter table public.free_access_codes enable row level security;
alter table public.cafe_access enable row level security;
grant select, insert, update, delete on public.free_access_codes, public.cafe_access to service_role;
create function public.initialize_new_cafe_access() returns trigger language plpgsql security definer set search_path to 'public' as $function$
begin
  insert into public.cafe_access(business_id,mode,access_end)
    values(new.id,'code',(now() at time zone coalesce(nullif(new.timezone,''),'UTC'))::date - 1) on conflict (business_id) do nothing;
  return new;
end $function$;
create trigger initialize_cafe_access after insert on public.businesses for each row execute function public.initialize_new_cafe_access();
create function public.admin_change_cafe_access(p_business_id uuid, p_action text, p_access_end date default null) returns jsonb language sql as $$ select null::jsonb $$;
create function public.guard_ai_team_rule_cafe_access() returns trigger language plpgsql as $$ begin return new; end $$;
create table public.memberships (business_id uuid, user_id uuid, role text, can_see_profit boolean, created_at timestamptz not null default now());
create table public.locations (id uuid default gen_random_uuid(), business_id uuid, name text, timezone text, open_hours jsonb, address_line1 text, address_line2 text, city text, region text, postal_code text, country_code text);
create table public.recovery_order (business_id uuid, bucket_code text, position integer, primary key (business_id, bucket_code));
create table public.orders (
  id uuid primary key, business_id uuid, location_id uuid, closed_at timestamptz,
  business_date date, gross_sales_cents bigint, discounts_cents bigint, refunds_cents bigint,
  tax_cents bigint, tip_cents bigint, net_sales_cents bigint, processing_fee_cents bigint,
  processing_fee_status text, dining_option text, source_channel text, guest_count integer,
  service_charges_cents bigint, gratuity_cents bigint, toast_excluded boolean, superseded_by text,
  customer_ref text, employee_id uuid, pos_order_id text
);
create table public.order_lines (
  id uuid, order_id uuid, menu_item_id uuid, name text, quantity numeric, net_sales_cents bigint,
  voided boolean, category text, ordered_at timestamptz, fulfillment_status text
);
create table public.cv_sales_days (
  business_id uuid, business_date date, net_sales_cents bigint, orders_count bigint, source text, status text
);
create table public.cv_labor_entries (
  business_id uuid, business_date date, regular_hours numeric, overtime_hours numeric, source text, status text
);
create view public.cv_inventory with (security_invoker=true) as
 select id as business_id, null::date as business_date, null::text as source, null::text as status,
        null::text as menu_item_ref, null::text as stock_status, null::numeric as quantity
 from public.businesses where false;
create table public.cv_expenses (
  business_id uuid, id uuid, spent_on date, amount_cents bigint, category_code text, source text, status text
);
create function public.running_cost_lines_for_month(uuid,date,date)
returns table(business_id uuid) language sql stable as $fixture$ select $1 where false $fixture$;
create view public.cv_running_cost_months with (security_invoker=true) as
 select r.business_id, null::date as business_date, null::text as category_code,
        null::bigint as amount_cents, null::date as as_of_date, null::text as source, null::text as status
 from public.businesses b cross join lateral public.running_cost_lines_for_month(b.id,current_date,current_date) r;
insert into public.businesses values
  ('11111111-1111-4111-8111-111111111111', 'Fixture cafe', 'Asia/Aden', 'YER'),
  ('22222222-2222-4222-8222-222222222222', 'Another tenant', 'Europe/London', 'GBP');
update public.cafe_access set mode='grandfathered', access_end=null;
insert into public.memberships values
  ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'owner', true);
insert into public.orders (id, business_id, business_date, net_sales_cents, customer_ref) values
  ('11111111-1111-4111-8111-111111111112', '11111111-1111-4111-8111-111111111111', '2026-11-28', 200, 'private-fixture-a'),
  ('22222222-2222-4222-8222-222222222223', '22222222-2222-4222-8222-222222222222', '2026-11-28', 700, 'private-fixture-b');
insert into public.order_lines (id, order_id, name, net_sales_cents) values
  ('11111111-1111-4111-8111-111111111113', '11111111-1111-4111-8111-111111111112', 'Latte', 200),
  ('22222222-2222-4222-8222-222222222224', '22222222-2222-4222-8222-222222222223', 'Espresso', 700);

create table public.employees (
  id uuid primary key, business_id uuid, pos_team_member_id text, display_name text, role text, active boolean,
  default_hourly_wage_cents bigint, wage_period text, wage_amount_cents bigint,
  min_weekly_minutes integer, max_weekly_minutes integer, available_days smallint[],
  preferred_language text, preferred_schedule_channel text, pos_display_name text,
  pos_last_role text, pos_last_wage_cents bigint, pos_last_active boolean, pos_last_synced_at timestamptz,
  phone_e164 text, staff_auth_user_id uuid
);
create table public.external_records (
  id uuid primary key, business_id uuid, provider text, entity text, source_account text, source_key text,
  reader_owner_user_id uuid, payload jsonb, payload_origin text, business_date date
);
create table public.external_record_changes (
  id bigint primary key, business_id uuid, provider text, source_account text, record_id uuid,
  reader_owner_user_id uuid, changed_at timestamptz, changes jsonb
);
create table public.external_resources (
  business_id uuid, provider text, source_account text, reader_owner_user_id uuid, resource text, status text
);
create table public.external_identifiers (
  business_id uuid, provider text, record_id uuid, namespace text, value text
);
create table public.external_record_links (
  business_id uuid, provider text, record_id uuid, target_provider text, target_id uuid
);
create table public.purchase_orders (id uuid primary key, business_id uuid, owner_user_id uuid);
create table public.ingredient_prices (id uuid, ingredient_id uuid, cost_per_base_unit_micros bigint);
create table public.ingredient_unit_conversions (id uuid, ingredient_id uuid, unit text);
create table public.expense_lines (id uuid, expense_id uuid, amount_cents bigint);
create table public.recipe_lines (menu_item_id uuid, ingredient_id uuid, quantity numeric);
create table public.connector_credentials (access_token_enc text);
create function public.is_member(target_business_id uuid) returns boolean
language sql security definer set search_path='' as $$
  select exists(select from public.memberships where business_id = target_business_id and user_id = auth.uid())
$$;

-- Values are invented. Two other principals occupy the same and another business.
insert into public.memberships values
 ('11111111-1111-4111-8111-111111111111', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'owner', true),
 ('22222222-2222-4222-8222-222222222222', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'owner', true);
insert into public.employees (id, business_id, display_name, role, default_hourly_wage_cents, phone_e164) values
 ('10101010-1010-4010-8010-101010101010','11111111-1111-4111-8111-111111111111','Fixture worker','Prep',1750,'fixture-private-contact'),
 ('20202020-2020-4020-8020-202020202020','22222222-2222-4222-8222-222222222222','Other worker','Prep',2200,'other-private-contact');

insert into public.external_records values
 ('55555555-5555-4555-8555-555555555551','11111111-1111-4111-8111-111111111111','toast','delivery','account-a','A',
  null,'{"pack":{"count":7},"historical":{"confirmed":true}}','historical_provider','2026-05-18'),
 ('55555555-5555-4555-8555-555555555552','11111111-1111-4111-8111-111111111111','toast','delivery','account-a','B',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','{"pack":{"count":11}}','provider','2026-11-28'),
 ('55555555-5555-4555-8555-555555555553','11111111-1111-4111-8111-111111111111','toast','delivery','account-b','PRIVATE',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','{"pack":{"count":101}}','provider','2026-11-28'),
 ('55555555-5555-4555-8555-555555555554','22222222-2222-4222-8222-222222222222','toast','delivery','account-c','OTHER',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc','{"pack":{"count":211}}','provider','2026-11-28'),
 ('55555555-5555-4555-8555-555555555555','11111111-1111-4111-8111-111111111111','toast','delivery',null,'UNLINKED',
  null,'{"pack":{"count":251}}','provider','2026-11-28');
insert into public.external_record_changes values
 (1,'11111111-1111-4111-8111-111111111111','toast','account-a','55555555-5555-4555-8555-555555555552',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2026-11-28T10:00Z','[{"path":"pack.count","before":7,"after":11}]'),
 (2,'11111111-1111-4111-8111-111111111111','toast','account-b','55555555-5555-4555-8555-555555555553',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','2026-11-28T10:00Z','[{"path":"pack.count","after":101}]');
insert into public.external_record_links values
 ('11111111-1111-4111-8111-111111111111','toast','55555555-5555-4555-8555-555555555551','toast','55555555-5555-4555-8555-555555555552'),
 ('11111111-1111-4111-8111-111111111111','toast','55555555-5555-4555-8555-555555555551','toast','55555555-5555-4555-8555-555555555553');

create table public.customer_visit_fixture (business_id uuid, owner_id uuid, business_date date, identity_ref text);
alter table public.customer_visit_fixture enable row level security;
create policy owner_visits on public.customer_visit_fixture for select to authenticated using (
  auth.role() = 'service_role'
  or (owner_id = auth.uid() and auth.role() = 'authenticated' and auth.email() is null)
);
insert into public.customer_visit_fixture values
 ('11111111-1111-4111-8111-111111111111','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2025-01-01','visits-a'),
 ('11111111-1111-4111-8111-111111111111','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','2026-11-28','visits-private'),
 ('22222222-2222-4222-8222-222222222222','cccccccc-cccc-4ccc-8ccc-cccccccccccc','2026-11-28','visits-other');
create view public.cv_customer_visits with (security_invoker=true) as
select business_id,business_date,identity_ref from public.customer_visit_fixture;
create view public.cv_customer_products with (security_invoker=true) as
select business_id,business_date,identity_ref from public.customer_visit_fixture;
create function public.customer_visits_for(cafe uuid, from_day date, to_day date)
returns setof public.cv_customer_visits language sql as $$
  select * from public.cv_customer_visits where business_id = cafe
    and (from_day is null or business_date >= from_day) and (to_day is null or business_date <= to_day)
$$;
create function public.customer_products_for(cafe uuid, from_day date, to_day date)
returns setof public.cv_customer_products language sql as $$
  select * from public.cv_customer_products where business_id = cafe
    and (from_day is null or business_date >= from_day) and (to_day is null or business_date <= to_day)
$$;
create table public.cafe_decisions (id uuid primary key, business_id uuid);
create table public.cafe_events (id uuid primary key, business_id uuid);
create table public.cafe_neighborhood_evidence (id uuid primary key, business_id uuid);
create table public.cafe_neighborhood_source_coverage (id uuid primary key, business_id uuid);
create table public.cafe_notes (id uuid primary key, business_id uuid);
create table public.cafe_suppliers (id uuid primary key, business_id uuid);
create table public.catalog_cost_history (id uuid primary key, business_id uuid);
create table public.catalog_cost_history_start (id uuid primary key, business_id uuid);
create table public.csv_import_jobs (id uuid primary key, business_id uuid);
create table public.csv_labor_import_rows (id uuid primary key, business_id uuid);
create table public.csv_sales_import_groups (id uuid primary key, business_id uuid);
create table public.daily_rollups (id uuid primary key, business_id uuid);
create table public.decision_outcomes (id uuid primary key, business_id uuid);
create table public.employee_pay_period_facts (id uuid primary key, business_id uuid);
create table public.employee_sales_rollup (id uuid primary key, business_id uuid);
create table public.expenses (id uuid primary key, business_id uuid);
create table public.hourly_sales_rollup (id uuid primary key, business_id uuid);
create table public.ingredients (id uuid primary key, business_id uuid);
create table public.menu_category_labels (id uuid primary key, business_id uuid);
create table public.menu_combo_components (id uuid primary key, business_id uuid);
create table public.menu_item_cost_fallbacks (id uuid primary key, business_id uuid);
create table public.menu_item_modifier_groups (id uuid primary key, business_id uuid);
create table public.menu_items (id uuid primary key, business_id uuid);
create table public.menu_market_price_observations (id uuid primary key, business_id uuid);
create table public.menu_price_history (id uuid primary key, business_id uuid);
create table public.menu_product_addons (id uuid primary key, business_id uuid);
create table public.modifier_recipes (id uuid primary key, business_id uuid);
create table public.owner_facts (id uuid primary key, business_id uuid);
create table public.pantry_modifier_links (id uuid primary key, business_id uuid);
create table public.pantry_stock_counts (id uuid primary key, business_id uuid);
create table public.pantry_stock_purchases (id uuid primary key, business_id uuid);
create table public.pos_import_reviews (id uuid primary key, business_id uuid);
create table public.pos_item_aliases (id uuid primary key, business_id uuid);
create table public.pos_scheduled_shifts (id uuid primary key, business_id uuid);
create table public.processing_fee_daily_candidates (id uuid primary key, business_id uuid);
create table public.processing_fee_daily_facts (id uuid primary key, business_id uuid);
create table public.processing_fee_rate_plans (id uuid primary key, business_id uuid);
create table public.recurring_costs (id uuid primary key, business_id uuid);
create table public.scheduled_shifts (id uuid primary key, business_id uuid);
create table public.staff_availability_exceptions (id uuid primary key, business_id uuid);
create table public.staff_availability_rules (id uuid primary key, business_id uuid);
create table public.staff_preference_windows (id uuid primary key, business_id uuid);
create table public.staff_qualifications (id uuid primary key, business_id uuid);
create table public.staff_rule_alerts (id uuid primary key, business_id uuid);
create table public.staff_schedules (id uuid primary key, business_id uuid);
create table public.staff_scheduling_compensation (id uuid primary key, business_id uuid);
create table public.timecards (id uuid primary key, business_id uuid);
create table public.toast_catalog_facts (id uuid primary key, business_id uuid);
create table public.toast_catalog_price_versions (id uuid primary key, business_id uuid);
create table public.toast_day_status (id uuid primary key, business_id uuid);
create table public.toast_employee_directory (id uuid primary key, business_id uuid);
create table public.toast_labor_entries (id uuid primary key, business_id uuid);
create table public.toast_location_mappings (business_id uuid, restaurant_guid uuid, verified_at timestamptz);
create table public.toast_order_revisions (id uuid primary key, business_id uuid);
create table public.toast_payment_facts (id uuid primary key, business_id uuid);
create table public.toast_refund_facts (id uuid primary key, business_id uuid);
create table public.toast_verified_report_evidence (id uuid primary key, business_id uuid);
create table public.toast_void_facts (id uuid primary key, business_id uuid);
create view public.cv_bills with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_card_fees with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_cash with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_dining_options with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_discounts with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_employee_sales with (security_invoker=true) as select id as business_id from public.businesses;
create function public.financial_periods_as_of(uuid,date,date,date)
returns table(business_id uuid) language sql stable as $fixture$ select * from public.running_cost_lines_for_month($1,$3,$2) $fixture$;
create view public.cv_financial_periods with (security_invoker=true) as
 select r.business_id from public.businesses b
 cross join lateral public.financial_periods_as_of(b.id,current_date,current_date,current_date) r;
create view public.cv_item_sales with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_item_sales_daily with (security_invoker=true) as select id as business_id from public.businesses;
create function public.menu_item_quantities_sold(uuid,date,date)
returns table(business_id uuid) language sql stable as $fixture$ select business_id from public.cv_item_sales_daily where business_id=$1 $fixture$;
create function public.inventory_evidence_for(uuid,date,date)
returns table(business_id uuid) language sql stable as $fixture$ select business_id from public.cv_inventory where business_id=$1 $fixture$;
create function public.initiative_daily_order_sales_proof(uuid,date)
returns bigint language sql stable as $fixture$ select count(*) from public.orders where business_id=$1 and business_date=$2 $fixture$;
create view public.cv_kitchen with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_menu with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_menu_product_costs with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_orders with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_owner_facts with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_payments with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_running_cost_days with (security_invoker=true) as select business_id from public.cv_running_cost_months;
create view public.cv_sales_hours with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_sales_live with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_shifts with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_staff with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_staff_clock_entries with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_toast_records with (security_invoker=true) as select id as business_id from public.businesses;
create view public.cv_voids_refunds with (security_invoker=true) as select id as business_id from public.businesses;
create table public.purchase_order_lines (id uuid primary key, business_id uuid);
create table public.purchase_receipts (id uuid primary key, business_id uuid);
create table public.purchase_receipt_lines (id uuid primary key, business_id uuid);
create table public.purchase_reconciliation_events (id uuid primary key, business_id uuid);
create table public.supplier_invoices (id uuid primary key, business_id uuid);
create table public.supplier_invoice_lines (id uuid primary key, business_id uuid);

create table public.toast_sync_runs (
  id uuid, business_id uuid, restaurant_guid uuid, kind text, requested_from date, requested_to date,
  state text, days_done integer, days_total integer, orders_seen integer, orders_unparsed integer,
  last_error_category text, started_at timestamptz, finished_at timestamptz
);
create table public.toast_day_pages (run_id uuid, business_date date, page integer, payload jsonb);
create table public.toast_order_events (
  business_id uuid, event_guid uuid, restaurant_guid uuid, event_time timestamptz, received_at timestamptz,
  state text, last_failure_category text, order_guid uuid, event_kind text, event_version integer, item_guid uuid
);
alter table public.external_record_changes add column restaurant_guid uuid;
alter table public.external_records add column restaurant_guid uuid;
insert into public.toast_location_mappings values
  ('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333331', '2026-11-24T12:00Z'),
  ('22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333332', '2026-11-24T12:00Z');
insert into public.external_records (id, business_id, provider, source_key, restaurant_guid, payload, payload_origin) values
  ('55555555-5555-4555-8555-555555555556','11111111-1111-4111-8111-111111111111','toast','HISTORY',
   '33333333-3333-4333-8333-333333333331','{"pack":{"count":5}}','historical_provider');
insert into public.external_record_changes (id, business_id, provider, restaurant_guid, changes) values
  (3, '11111111-1111-4111-8111-111111111111', 'toast', '33333333-3333-4333-8333-333333333331', '[{"path":"pack.count","before":5,"after":7}]'),
  (4, '11111111-1111-4111-8111-111111111111', 'toast', '33333333-3333-4333-8333-333333333332', '[{"path":"private","after":51}]'),
  (5, '11111111-1111-4111-8111-111111111111', 'other', '33333333-3333-4333-8333-333333333331', '[{"path":"private","after":52}]');
-- Native source evidence used by provider-independent SQL after CV retirement.
alter table public.orders add column processing_fee_provider text;
update public.orders set processing_fee_provider = case
 when business_id = '11111111-1111-4111-8111-111111111111' then 'toast' else 'square' end;
alter table public.external_records add column payload_sha256 text;
update public.external_records set payload_sha256 = 'fixture-' || source_key;
alter table public.external_resources add column last_complete_commit uuid;
create table public.external_observation_members (
  business_id uuid, provider text, observation_id uuid, record_id uuid, observed_sha256 text
);
insert into public.external_observation_members
select business_id,provider,'66666666-6666-4666-8666-666666666661',id,payload_sha256
from public.external_records where source_key in ('A','B','PRIVATE','OTHER','UNLINKED');
create table public.toast_payment_day_events (
  business_id uuid, restaurant_guid uuid, payment_guid uuid, kind text,
  event_business_date date, observed_at timestamptz
);
insert into public.toast_payment_day_events values
 ('11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333331','77777777-7777-4777-8777-777777777771','refunded','2026-11-28','2026-11-28T12:00Z'),
 ('11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333332','77777777-7777-4777-8777-777777777772','voided','2026-11-28','2026-11-28T12:00Z'),
 ('22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333332','77777777-7777-4777-8777-777777777773','refunded','2026-11-28','2026-11-28T12:00Z');
alter table public.toast_payment_facts
  add column payment_ref text, add column original_processing_fee_cents bigint,
  add column fee_status text, add column business_date date;
insert into public.toast_payment_facts (id,business_id,payment_ref,original_processing_fee_cents,fee_status,business_date) values
 ('88888888-8888-4888-8888-888888888881','11111111-1111-4111-8111-111111111111','paid',31,'actual','2026-11-28'),
 ('88888888-8888-4888-8888-888888888882','11111111-1111-4111-8111-111111111111','unverified',null,'missing','2026-11-28'),
 ('88888888-8888-4888-8888-888888888883','22222222-2222-4222-8222-222222222222','other',99,'actual','2026-11-28');
alter table public.timecards add column hourly_wage_cents bigint,
  add column clock_in timestamptz, add column clock_out timestamptz,
  add column source_type text, add column wage_source text;
insert into public.timecards (id,business_id,hourly_wage_cents,clock_in,clock_out,source_type,wage_source) values
 ('99999999-9999-4999-8999-999999999991','11111111-1111-4111-8111-111111111111',1750,'2026-11-28T08:00Z','2026-11-28T10:00Z','connected_pos','pos'),
 ('99999999-9999-4999-8999-999999999992','11111111-1111-4111-8111-111111111111',null,'2026-11-28T10:00Z',null,'connected_pos','unknown'),
 ('99999999-9999-4999-8999-999999999993','11111111-1111-4111-8111-111111111111',2000,'2026-11-28T12:00Z','2026-11-28T14:00Z','owner_schedule','estimate'),
 ('99999999-9999-4999-8999-999999999994','22222222-2222-4222-8222-222222222222',2300,'2026-11-28T08:00Z','2026-11-28T10:00Z','connected_pos','pos');

-- The legacy #593 and #618 regression jobs exercise actual native source
-- writers. This Next fixture tests the retirement precondition only.
-- Disposable migration gate fixture only: model a committed source-only
-- incremental observation, not the abandoned fee writer.
create table public.external_sync_checkpoints (
  business_id uuid, provider text, source_account text, resource text, stream text,
  last_complete_at timestamptz, last_complete_mode text, last_complete_scope jsonb
);
insert into public.external_sync_checkpoints
select business_id,'toast',restaurant_guid::text,'order','modified-orders',
  clock_timestamp(),'incremental','{"modifiedThrough":"2026-12-01T00:00:00Z"}'::jsonb
from public.toast_location_mappings where verified_at is not null;

grant select on all tables in schema public to authenticated;

-- The onboarding function as production has it (it predates this repository's migrations).
create function public.ensure_owner_onboarding_business(p_owner_user_id uuid, p_name text, p_recovery_order text[])
returns uuid language plpgsql set search_path to '' as $function$
declare v_business_id uuid;
begin
  if p_owner_user_id is null or p_name is null or btrim(p_name)='' or char_length(p_name)>80
    or p_recovery_order is null or cardinality(p_recovery_order)=0 then
    raise exception 'invalid_onboarding_input' using errcode='22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('owner-onboarding:'||p_owner_user_id::text,0));
  if exists(select 1 from public.employees where staff_auth_user_id=p_owner_user_id) then
    raise exception 'staff_account_restricted' using errcode='42501';
  end if;
  select m.business_id into v_business_id from public.memberships m
    join public.businesses b on b.id=m.business_id
    where m.user_id=p_owner_user_id and b.is_demo=false
    order by m.created_at,m.business_id limit 1;
  if v_business_id is not null then return v_business_id; end if;
  insert into public.businesses(name,is_demo) values(p_name,false) returning id into v_business_id;
  insert into public.memberships(business_id,user_id,role,can_see_profit)
    values(v_business_id,p_owner_user_id,'owner',true);
  insert into public.recovery_order(business_id,bucket_code,position)
    select v_business_id,bucket,(position-1)::integer
    from unnest(p_recovery_order) with ordinality as r(bucket,position);
  return v_business_id;
end $function$;
revoke all on function public.ensure_owner_onboarding_business(uuid,text,text[]) from public;
