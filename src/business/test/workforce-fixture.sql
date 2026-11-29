-- Disposable PostgreSQL test only.
revoke all on schema public from public;
create schema auth;
create table public.businesses (id uuid primary key, name text, timezone text, currency text);
create table public.memberships (business_id uuid, user_id uuid, role text, can_see_profit boolean);
create table public.locations (id uuid, business_id uuid, name text, timezone text, open_hours jsonb);
create table public.orders (
  id uuid primary key, business_id uuid, location_id uuid, closed_at timestamptz,
  business_date date, gross_sales_cents bigint, discounts_cents bigint, refunds_cents bigint,
  tax_cents bigint, tip_cents bigint, net_sales_cents bigint, processing_fee_cents bigint,
  processing_fee_status text, dining_option text, source_channel text, guest_count integer,
  service_charges_cents bigint, gratuity_cents bigint, toast_excluded boolean, superseded_by text,
  customer_ref text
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
create table public.cv_inventory (
  business_id uuid, business_date date, source text, status text, menu_item_ref text, stock_status text, quantity numeric
);
create table public.cv_expenses (
  business_id uuid, id uuid, spent_on date, amount_cents bigint, category_code text, source text, status text
);
create table public.cv_running_cost_months (
  business_id uuid, business_date date, category_code text, amount_cents bigint, as_of_date date, source text, status text
);
insert into public.businesses values
  ('11111111-1111-4111-8111-111111111111', 'Fixture cafe', 'Asia/Aden', 'YER'),
  ('22222222-2222-4222-8222-222222222222', 'Another tenant', 'Europe/London', 'GBP');
insert into public.memberships values
  ('11111111-1111-4111-8111-111111111111', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'owner', true);
insert into public.orders (id, business_id, business_date, net_sales_cents, customer_ref) values
  ('11111111-1111-4111-8111-111111111112', '11111111-1111-4111-8111-111111111111', '2026-11-28', 200, 'private-fixture-a'),
  ('22222222-2222-4222-8222-222222222223', '22222222-2222-4222-8222-222222222222', '2026-11-28', 700, 'private-fixture-b');
insert into public.order_lines (id, order_id, name, net_sales_cents) values
  ('11111111-1111-4111-8111-111111111113', '11111111-1111-4111-8111-111111111112', 'Latte', 200),
  ('22222222-2222-4222-8222-222222222224', '22222222-2222-4222-8222-222222222223', 'Espresso', 700);
