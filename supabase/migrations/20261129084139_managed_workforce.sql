create role aicafe_workforce_app nologin;
create role aicafe_business_reader nologin;
-- Owns fixed canonical read wrappers so deployed owner RLS also applies inside them.
create role aicafe_canonical_reader nologin inherit in role authenticated;
grant aicafe_canonical_reader to current_user with set true;

create schema aicafe_workforce;
create schema aicafe_records;
revoke all on schema aicafe_workforce, aicafe_records from public;
grant usage on schema aicafe_workforce to aicafe_workforce_app;
grant usage on schema aicafe_records to aicafe_business_reader;

create table aicafe_workforce.employees (
  id uuid primary key,
  business_id uuid not null references public.businesses (id),
  authorized_by uuid not null,
  name text not null,
  role text not null,
  objectives text not null,
  autonomous boolean not null,
  state text not null default 'provisioning'
    check (state in ('provisioning', 'active', 'paused', 'removed')),
  grant_digest text not null unique,
  agent_id text unique,
  work_session_id text unique,
  created_at timestamptz not null default now(),
  unique (business_id, id)
);

create table aicafe_workforce.lessons (
  business_id uuid not null,
  employee_id uuid not null,
  id uuid not null,
  topic text not null,
  lesson text not null,
  source text not null,
  revision integer not null default 1,
  author text not null check (author in ('employee', 'owner')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revoked_at timestamptz,
  primary key (business_id, employee_id, id),
  foreign key (business_id, employee_id)
    references aicafe_workforce.employees (business_id, id)
);

-- Session and automation creation have no documented provider idempotency.
-- Receipts preserve the first request through uncertain responses and bind peer access.
create table aicafe_workforce.work_requests (
  business_id uuid not null,
  kind text not null check (kind in ('conversation', 'peer', 'routine', 'work', 'agent')),
  requester_id uuid not null,
  request_id uuid not null,
  recipient_id uuid not null,
  input_digest text not null,
  dispatched boolean not null default false,
  native_id text unique,
  primary key (business_id, kind, requester_id, request_id),
  foreign key (business_id, recipient_id)
    references aicafe_workforce.employees (business_id, id)
);
create index on aicafe_workforce.work_requests (business_id, recipient_id);

-- This binding uses the actual authenticated PostgreSQL login. SQL issued by a
-- model cannot set session_user to another login or change this mapping.
create table aicafe_workforce.reader_businesses (
  login name primary key,
  business_id uuid not null references public.businesses (id),
  owner_id uuid not null
);

alter table aicafe_workforce.employees enable row level security;
alter table aicafe_workforce.lessons enable row level security;
alter table aicafe_workforce.reader_businesses enable row level security;
alter table aicafe_workforce.work_requests enable row level security;
grant select, insert, update, delete on aicafe_workforce.work_requests to aicafe_workforce_app;
create policy workforce_application on aicafe_workforce.work_requests
  to aicafe_workforce_app using (true) with check (true);
grant select, insert, update on aicafe_workforce.employees, aicafe_workforce.lessons
  to aicafe_workforce_app;
create policy workforce_application on aicafe_workforce.employees
  to aicafe_workforce_app using (true) with check (true);
create policy workforce_application on aicafe_workforce.lessons
  to aicafe_workforce_app using (true) with check (true);

-- Only the private application role can verify delegated owner authority.
-- The row lock keeps an authorized database transaction ordered with changes
-- to the membership that delegated it.
create function aicafe_workforce.owner_authorized(business uuid, account uuid)
returns boolean
language sql security definer set search_path = ''
as $$
  select exists (
    select 1 from public.memberships m
    where m.business_id = business and m.user_id = account
      and m.role = 'owner' and m.can_see_profit
    for share of m
  )
$$;
revoke all on function aicafe_workforce.owner_authorized(uuid, uuid) from public;
grant execute on function aicafe_workforce.owner_authorized(uuid, uuid) to aicafe_workforce_app;

-- A native login binds the tenant and the authorizing owner. The reader has no
-- grants on the source tables or credentials. The application holds the current
-- employee and delegating membership grants while this connection does the read.
create view aicafe_records.reader_context with (security_barrier = true) as
select r.business_id, r.owner_id
from aicafe_workforce.reader_businesses r
join public.memberships m on m.business_id = r.business_id and m.user_id = r.owner_id
where r.login = session_user and m.role = 'owner' and m.can_see_profit;

grant usage, create on schema aicafe_records to aicafe_canonical_reader;
grant select on aicafe_records.reader_context to aicafe_canonical_reader;

-- This deployed membership helper previously inherited EXECUTE for PUBLIC.
-- The explicitly granted app roles retain their access. The legacy research
-- view owner also uses membership policies. Trigger-only functions cannot be
-- invoked as SQL functions and retain their current grants.
do $acl$
begin
  if to_regprocedure('public.is_member(uuid)') is not null then
    execute 'grant execute on function public.is_member(uuid) to authenticated';
    if exists (select from pg_roles where rolname = 'aicafe_research_view_owner') then
      execute 'grant execute on function public.is_member(uuid) to aicafe_research_view_owner';
    end if;
    execute 'revoke execute on function public.is_member(uuid) from public';
  end if;
end
$acl$;

create view aicafe_records.business with (security_barrier = true) as
select b.*
from public.businesses b
join aicafe_records.reader_context s on s.business_id = b.id;

create view aicafe_records.locations with (security_barrier = true) as
select l.*
from public.locations l
join aicafe_records.reader_context s on s.business_id = l.business_id;

create view aicafe_records.orders with (security_barrier = true) as
select o.id, o.business_id, o.location_id, o.closed_at, o.business_date, o.gross_sales_cents,
       o.discounts_cents, o.refunds_cents, o.tax_cents, o.tip_cents, o.net_sales_cents,
       o.processing_fee_cents, o.processing_fee_status, o.dining_option, o.source_channel,
       o.guest_count, o.service_charges_cents, o.gratuity_cents, o.toast_excluded,
       o.employee_id, o.pos_order_id, o.superseded_by,
       (o.superseded_by is not null) as superseded
from public.orders o
join aicafe_records.reader_context s on s.business_id = o.business_id;

create view aicafe_records.order_lines with (security_barrier = true) as
select l.*
from public.order_lines l
join aicafe_records.orders o on o.id = l.order_id;

create view aicafe_records.employees with (security_barrier = true) as
select e.id, e.business_id, e.pos_team_member_id, e.display_name, e.role, e.active,
       e.default_hourly_wage_cents, e.wage_period, e.wage_amount_cents,
       e.min_weekly_minutes, e.max_weekly_minutes, e.available_days,
       e.preferred_language, e.preferred_schedule_channel,
       e.pos_display_name, e.pos_last_role, e.pos_last_wage_cents, e.pos_last_active, e.pos_last_synced_at
from public.employees e
join aicafe_records.reader_context s on s.business_id = e.business_id;

-- The unified parent relations already include the Toast partitions. Preserve
-- original payload/revision and observed source fields. Historical Toast rows
-- created before account linkage can inherit their verified restaurant scope.
-- Connection credentials live separately.
create view aicafe_records.external_records with (security_barrier = true) as
select r.*
from public.external_records r
join aicafe_records.reader_context s on s.business_id = r.business_id
where (r.source_account is not null or (
    r.provider = 'toast' and exists (
      select from public.toast_location_mappings m
      where m.business_id = r.business_id and m.restaurant_guid = r.restaurant_guid
        and m.verified_at is not null
    )
  ))
  and (r.reader_owner_user_id is null or r.reader_owner_user_id = s.owner_id);

create view aicafe_records.external_record_changes with (security_barrier = true) as
select r.*
from public.external_record_changes r
join aicafe_records.reader_context s on s.business_id = r.business_id
where (r.source_account is not null or (
    r.provider = 'toast' and exists (
      select from public.toast_location_mappings m
      where m.business_id = r.business_id and m.restaurant_guid = r.restaurant_guid
        and m.verified_at is not null
    )
  ))
  and (r.reader_owner_user_id is null or r.reader_owner_user_id = s.owner_id);

create view aicafe_records.external_resources with (security_barrier = true) as
select r.*
from public.external_resources r
join aicafe_records.reader_context s on s.business_id = r.business_id
where r.reader_owner_user_id is null or r.reader_owner_user_id = s.owner_id;

create view aicafe_records.external_identifiers with (security_barrier = true) as
select i.*
from public.external_identifiers i
join aicafe_records.external_records r
  on r.business_id = i.business_id and r.provider = i.provider and r.id = i.record_id;

create view aicafe_records.external_record_links with (security_barrier = true) as
select l.*
from public.external_record_links l
join aicafe_records.external_records r
  on r.business_id = l.business_id and r.provider = l.provider and r.id = l.record_id
where l.target_id is null or exists (
  select from aicafe_records.external_records t
  where t.business_id = l.business_id and t.provider = l.target_provider and t.id = l.target_id
);

comment on view aicafe_records.external_records is
  'Original provider evidence and source metadata. payload_origin distinguishes provider data and historical projections. Use external_resources for coverage and external_record_changes for revisions.';
comment on view aicafe_records.orders is
  'Canonical order facts. Inspect toast_excluded and superseded when determining valid sales coverage.';
comment on view aicafe_records.employees is
  'Individual operating and compensation facts. Contact delivery and account identifiers are handled by the authorized staff connector.';

-- Native grants define the business data boundary. This migration-time list
-- names reviewed source objects with a direct tenant key. It has no role in
-- admitting SQL, choosing tools, limiting analyses, or shaping model output.
do $business$
declare relation text;
begin
  foreach relation in array array[
    'cafe_decisions', 'cafe_events', 'cafe_neighborhood_evidence', 'cafe_neighborhood_source_coverage',
    'cafe_notes', 'cafe_suppliers', 'catalog_cost_history', 'catalog_cost_history_start',
    'csv_import_jobs', 'csv_labor_import_rows', 'csv_sales_import_groups', 'daily_rollups',
    'decision_outcomes', 'employee_pay_period_facts', 'employee_sales_rollup', 'expenses',
    'hourly_sales_rollup', 'ingredients', 'menu_category_labels', 'menu_combo_components',
    'menu_item_cost_fallbacks', 'menu_item_modifier_groups', 'menu_items', 'menu_market_price_observations',
    'menu_price_history', 'menu_product_addons', 'modifier_recipes', 'owner_facts',
    'pantry_modifier_links', 'pantry_stock_counts', 'pantry_stock_purchases',
    'pos_import_reviews', 'pos_item_aliases', 'pos_scheduled_shifts', 'processing_fee_daily_candidates',
    'processing_fee_daily_facts', 'processing_fee_rate_plans',
    'recurring_costs', 'scheduled_shifts', 'staff_availability_exceptions', 'staff_availability_rules',
    'staff_preference_windows', 'staff_qualifications', 'staff_rule_alerts', 'staff_schedules',
    'staff_scheduling_compensation', 'timecards',
    'toast_catalog_facts', 'toast_catalog_price_versions', 'toast_day_status',
    'toast_employee_directory', 'toast_labor_entries', 'toast_location_mappings',
    'toast_order_revisions', 'toast_payment_facts', 'toast_refund_facts', 'toast_verified_report_evidence', 'toast_void_facts'
  ] loop
    execute format(
      'create view aicafe_records.%1$I with (security_barrier = true) as
       select r.* from public.%1$I r join aicafe_records.reader_context s on s.business_id = r.business_id',
      relation
    );
  end loop;
end
$business$;

create view aicafe_records.ingredient_prices with (security_barrier = true) as
select r.* from public.ingredient_prices r join aicafe_records.ingredients i on i.id = r.ingredient_id;

create view aicafe_records.ingredient_unit_conversions with (security_barrier = true) as
select r.* from public.ingredient_unit_conversions r join aicafe_records.ingredients i on i.id = r.ingredient_id;

create view aicafe_records.expense_lines with (security_barrier = true) as
select r.* from public.expense_lines r join aicafe_records.expenses e on e.id = r.expense_id;

create view aicafe_records.recipe_lines with (security_barrier = true) as
select r.* from public.recipe_lines r join aicafe_records.menu_items m on m.id = r.menu_item_id;

create view aicafe_records.toast_sync_runs with (security_barrier = true) as
select r.id, r.business_id, r.restaurant_guid, r.kind, r.requested_from, r.requested_to,
       r.state, r.days_done, r.days_total, r.orders_seen, r.orders_unparsed,
       r.last_error_category, r.started_at, r.finished_at
from public.toast_sync_runs r
join aicafe_records.reader_context s on s.business_id = r.business_id;

create view aicafe_records.toast_day_pages with (security_barrier = true) as
select r.business_id, p.run_id, p.business_date, p.page, p.payload
from public.toast_day_pages p join aicafe_records.toast_sync_runs r on r.id = p.run_id;

create view aicafe_records.toast_order_events with (security_barrier = true) as
select r.business_id, r.event_guid, r.restaurant_guid, r.event_time, r.received_at,
       r.state, r.last_failure_category, r.order_guid, r.event_kind, r.event_version, r.item_guid
from public.toast_order_events r
join aicafe_records.reader_context s on s.business_id = r.business_id;

-- Existing Supabase canonical views are security_invoker. Use an owner-RLS
-- reader with a claim derived solely from the immutable PostgreSQL login.
-- These fixed functions never run employee-provided SQL. Transaction-local settings are saved and restored in each fixed wrapper;
-- PostgreSQL rolls back changes on error. Managed Supabase rejects custom GUC
-- names in CREATE FUNCTION SET clauses for its restricted postgres role.
create function aicafe_records.canonical_business()
returns uuid language plpgsql set search_path = '' as $scope$
declare principal record;
begin
  select * into principal from aicafe_records.reader_context;
  if not found then return null; end if;
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.email', '', true);
  perform set_config('request.jwt.claim.sub', principal.owner_id::text, true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', principal.owner_id, 'role', 'authenticated')::text, true);
  perform set_config('app.supervisor_research_business_id', principal.business_id::text, true);
  return principal.business_id;
end
$scope$;
revoke all on function aicafe_records.canonical_business() from public;
grant execute on function aicafe_records.canonical_business() to aicafe_canonical_reader;

do $canonical$
declare relation text;
begin
  foreach relation in array array[
    'cv_bills', 'cv_card_fees', 'cv_cash', 'cv_customer_products', 'cv_customer_visits',
    'cv_dining_options', 'cv_discounts', 'cv_employee_sales', 'cv_expenses', 'cv_financial_periods',
    'cv_inventory', 'cv_item_sales', 'cv_item_sales_daily', 'cv_kitchen', 'cv_labor_entries',
    'cv_menu', 'cv_menu_product_costs', 'cv_orders', 'cv_owner_facts', 'cv_payments',
    'cv_running_cost_days', 'cv_running_cost_months', 'cv_sales_days', 'cv_sales_hours',
    'cv_sales_live', 'cv_shifts', 'cv_staff', 'cv_staff_clock_entries', 'cv_toast_records', 'cv_voids_refunds',
    'purchase_orders', 'purchase_order_lines', 'purchase_receipts', 'purchase_receipt_lines',
    'purchase_reconciliation_events', 'supplier_invoices', 'supplier_invoice_lines'
  ] loop
    execute format($function$
      create function aicafe_records.%1$I()
      returns setof public.%1$I language plpgsql security definer
      set search_path = ''
      as $read$
      declare
        saved_claims text[] := array[current_setting('request.jwt.claim.sub', true), current_setting('request.jwt.claims', true), current_setting('request.jwt.claim.role', true), current_setting('request.jwt.claim.email', true), current_setting('app.supervisor_research_business_id', true)];
        cafe uuid;
      begin
        cafe := aicafe_records.canonical_business();
        if cafe is null then return; end if;
        return query select r.* from public.%1$I r where r.business_id = cafe;
        perform set_config('request.jwt.claim.sub', coalesce(saved_claims[1], ''), true);
        perform set_config('request.jwt.claims', coalesce(saved_claims[2], ''), true);
        perform set_config('request.jwt.claim.role', coalesce(saved_claims[3], ''), true);
        perform set_config('request.jwt.claim.email', coalesce(saved_claims[4], ''), true);
        perform set_config('app.supervisor_research_business_id', coalesce(saved_claims[5], ''), true);
      end
      $read$
    $function$, relation);
    execute format('alter function aicafe_records.%I() owner to aicafe_canonical_reader', relation);
    execute format('revoke all on function aicafe_records.%I() from public', relation);
    execute format('grant execute on function aicafe_records.%I() to aicafe_business_reader', relation);
    execute format('create view aicafe_records.%1$I as select * from aicafe_records.%1$I()', relation);
  end loop;
end
$canonical$;

-- Keep the deployed date-aware entrypoints available for targeted investigations.
do $canonical_ranges$
declare entry record;
begin
  for entry in select * from (values
    ('customer_visits_for', 'cv_customer_visits'),
    ('customer_products_for', 'cv_customer_products')
  ) sources(function_name, relation) loop
    execute format($function$
      create function aicafe_records.%1$I(from_day date default null, to_day date default null)
      returns setof public.%2$I language plpgsql security definer
      set search_path = ''
      as $read$
      declare
        saved_claims text[] := array[current_setting('request.jwt.claim.sub', true), current_setting('request.jwt.claims', true), current_setting('request.jwt.claim.role', true), current_setting('request.jwt.claim.email', true), current_setting('app.supervisor_research_business_id', true)];
        cafe uuid;
      begin
        cafe := aicafe_records.canonical_business();
        if cafe is null then return; end if;
        return query select * from public.%1$I(cafe, from_day, to_day);
        perform set_config('request.jwt.claim.sub', coalesce(saved_claims[1], ''), true);
        perform set_config('request.jwt.claims', coalesce(saved_claims[2], ''), true);
        perform set_config('request.jwt.claim.role', coalesce(saved_claims[3], ''), true);
        perform set_config('request.jwt.claim.email', coalesce(saved_claims[4], ''), true);
        perform set_config('app.supervisor_research_business_id', coalesce(saved_claims[5], ''), true);
      end
      $read$
    $function$, entry.function_name, entry.relation);
    execute format('alter function aicafe_records.%I(date,date) owner to aicafe_canonical_reader', entry.function_name);
    execute format('revoke all on function aicafe_records.%I(date,date) from public', entry.function_name);
    execute format('grant execute on function aicafe_records.%I(date,date) to aicafe_business_reader', entry.function_name);
  end loop;
end
$canonical_ranges$;

create view aicafe_records.sales_days as select * from aicafe_records.cv_sales_days;
create view aicafe_records.inventory as select * from aicafe_records.cv_inventory;
create view aicafe_records.running_cost_months as select * from aicafe_records.cv_running_cost_months;
create view aicafe_records.labor_days as
select business_date, source, status, sum(regular_hours) as regular_hours, sum(overtime_hours) as overtime_hours
from aicafe_records.cv_labor_entries
group by business_date, source, status;

revoke create on schema aicafe_records from aicafe_canonical_reader;
grant select on all tables in schema aicafe_records to aicafe_business_reader;

-- Assistant UI has a feedback adapter, but managed session items have no native
-- rating mutation. Retain only the owner rating and native message reference.
create table aicafe_workforce.conversation_feedback (
  business_id uuid not null,
  owner_id uuid not null,
  employee_id uuid not null,
  session_id text not null,
  message_id text not null,
  rating text not null check (rating in ('positive', 'negative')),
  comment text,
  updated_at timestamptz not null default now(),
  primary key (business_id, owner_id, employee_id, session_id, message_id),
  foreign key (business_id, employee_id) references aicafe_workforce.employees (business_id, id)
);
alter table aicafe_workforce.conversation_feedback enable row level security;
grant select, insert, update, delete on aicafe_workforce.conversation_feedback to aicafe_workforce_app;
create policy workforce_application on aicafe_workforce.conversation_feedback
  to aicafe_workforce_app using (true) with check (true);
