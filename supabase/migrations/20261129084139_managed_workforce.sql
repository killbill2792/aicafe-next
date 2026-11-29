create role aicafe_workforce_app nologin;
create role aicafe_business_reader nologin;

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
  vault_id text unique,
  work_session_id text unique,
  work_session_pending boolean not null default false,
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

-- Session creation starts work and has no native idempotency key. Receipts
-- preserve that first request through uncertain responses and bind peer access.
create table aicafe_workforce.session_requests (
  business_id uuid not null,
  kind text not null check (kind in ('conversation', 'peer')),
  requester_id uuid not null,
  request_id uuid not null,
  recipient_id uuid not null,
  input_digest text not null,
  session_id text unique,
  primary key (business_id, kind, requester_id, request_id),
  foreign key (business_id, recipient_id)
    references aicafe_workforce.employees (business_id, id)
);
create index on aicafe_workforce.session_requests (business_id, recipient_id);

-- This binding uses the actual authenticated PostgreSQL login. SQL issued by a
-- model cannot set session_user to another login or change this mapping.
create table aicafe_workforce.reader_businesses (
  login name primary key,
  business_id uuid not null references public.businesses (id)
);

alter table aicafe_workforce.employees enable row level security;
alter table aicafe_workforce.lessons enable row level security;
alter table aicafe_workforce.reader_businesses enable row level security;
alter table aicafe_workforce.session_requests enable row level security;
grant select, insert, update, delete on aicafe_workforce.session_requests to aicafe_workforce_app;
create policy workforce_application on aicafe_workforce.session_requests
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

-- These views use their owner's SELECT privileges and bind every row to the
-- reader login. The reader has no grants on the base records or binding table.
create view aicafe_records.business with (security_barrier = true) as
select b.id, b.name, b.timezone, b.currency
from public.businesses b
join aicafe_workforce.reader_businesses scope on scope.business_id = b.id
where scope.login = session_user;

create view aicafe_records.locations with (security_barrier = true) as
select l.id, l.name, l.timezone, l.open_hours
from public.locations l
join aicafe_records.business b on b.id = l.business_id;

create view aicafe_records.orders with (security_barrier = true) as
select o.id, o.location_id, o.closed_at, o.business_date, o.gross_sales_cents,
       o.discounts_cents, o.refunds_cents, o.tax_cents, o.tip_cents, o.net_sales_cents,
       o.processing_fee_cents, o.processing_fee_status, o.dining_option, o.source_channel,
       o.guest_count, o.service_charges_cents, o.gratuity_cents, o.toast_excluded,
       (o.superseded_by is not null) as superseded
from public.orders o
join aicafe_records.business b on b.id = o.business_id;

create view aicafe_records.order_lines with (security_barrier = true) as
select l.id, l.order_id, l.menu_item_id, l.name, l.quantity, l.net_sales_cents,
       l.voided, l.category, l.ordered_at, l.fulfillment_status
from public.order_lines l
join public.orders o on o.id = l.order_id
join aicafe_records.business b on b.id = o.business_id;

create view aicafe_records.sales_days with (security_barrier = true) as
select s.business_date, s.net_sales_cents, s.orders_count, s.source, s.status
from public.cv_sales_days s
join aicafe_records.business b on b.id = s.business_id;

grant select on aicafe_records.business, aicafe_records.locations,
  aicafe_records.orders, aicafe_records.order_lines, aicafe_records.sales_days
  to aicafe_business_reader;

comment on view aicafe_records.orders is
  'Canonical order facts. Inspect toast_excluded and superseded when determining valid sales coverage.';
comment on view aicafe_records.sales_days is
  'Existing daily business rollups with provider and coverage status.';

create view aicafe_records.labor_days with (security_barrier = true) as
select l.business_date, l.source, l.status,
       sum(l.regular_hours) as regular_hours,
       sum(l.overtime_hours) as overtime_hours
from public.cv_labor_entries l
join aicafe_records.business b on b.id = l.business_id
group by l.business_date, l.source, l.status;

create view aicafe_records.inventory with (security_barrier = true) as
select i.business_date, i.source, i.status, i.menu_item_ref, i.stock_status, i.quantity
from public.cv_inventory i
join aicafe_records.business b on b.id = i.business_id;

create view aicafe_records.expenses with (security_barrier = true) as
select e.id, e.spent_on, e.amount_cents, e.category_code, e.source, e.status
from public.cv_expenses e
join aicafe_records.business b on b.id = e.business_id;

create view aicafe_records.running_cost_months with (security_barrier = true) as
select r.business_date, r.category_code, r.amount_cents, r.as_of_date, r.source, r.status
from public.cv_running_cost_months r
join aicafe_records.business b on b.id = r.business_id;

grant select on aicafe_records.labor_days, aicafe_records.inventory,
  aicafe_records.expenses, aicafe_records.running_cost_months
  to aicafe_business_reader;
