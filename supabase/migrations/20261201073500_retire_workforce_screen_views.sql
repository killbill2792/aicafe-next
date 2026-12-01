-- Retire AI Cafe Next's screen-derived interface, not the shared source schema.
-- Native SQL remains available through the existing tenant/owner-scoped relations.
-- Do not edit or drop public.cv_*: the legacy POS post-import rollup still uses them.
-- Purchasing and bounded customer evidence functions retain their existing owner RLS.
set lock_timeout = '5s';
set statement_timeout = '60s';

-- Preserve underlying provider provenance formerly discoverable only through CVs.
-- These are read-only source projections, not calculated metrics or copied storage.
create or replace view aicafe_records.orders with (security_barrier = true) as
select o.id, o.business_id, o.location_id, o.closed_at, o.business_date, o.gross_sales_cents,
       o.discounts_cents, o.refunds_cents, o.tax_cents, o.tip_cents, o.net_sales_cents,
       o.processing_fee_cents, o.processing_fee_status, o.dining_option, o.source_channel,
       o.guest_count, o.service_charges_cents, o.gratuity_cents, o.toast_excluded,
       o.employee_id, o.pos_order_id, o.superseded_by,
       (o.superseded_by is not null) as superseded, o.processing_fee_provider
from public.orders o
join aicafe_records.reader_context s on s.business_id = o.business_id;

-- Match the source RLS policy: observation membership inherits the visible
-- original record's business/owner scope. Payload hashes and receipts allow
-- the agent to establish whether a completed observation actually saw a value.
create view aicafe_records.external_observation_members with (security_barrier = true) as
select m.business_id, m.provider, m.observation_id, m.record_id, m.observed_sha256
from public.external_observation_members m
join aicafe_records.external_records r
  on (r.business_id, r.provider, r.id) = (m.business_id, m.provider, m.record_id);

create view aicafe_records.toast_payment_day_events with (security_barrier = true) as
select e.business_id, e.restaurant_guid, e.payment_guid, e.kind,
       e.event_business_date, e.observed_at
from public.toast_payment_day_events e
join aicafe_records.reader_context s on s.business_id = e.business_id
where exists (select from public.toast_location_mappings m
  where (m.business_id, m.restaurant_guid) = (e.business_id, e.restaurant_guid)
    and m.verified_at is not null);

comment on view aicafe_records.external_observation_members is
  'Original observation membership, scoped through its source record. Compare observation_id to external_resources.last_complete_commit and observed_sha256 to external_records.payload_sha256; a record alone does not prove current coverage.';
comment on view aicafe_records.toast_payment_day_events is
  'Provider-observed payment refund/void date events; a date event does not prove a monetary amount.';
grant select on aicafe_records.external_observation_members, aicafe_records.toast_payment_day_events to aicafe_business_reader;

drop view aicafe_records.sales_days, aicafe_records.inventory,
  aicafe_records.running_cost_months, aicafe_records.labor_days restrict;

drop view
  aicafe_records.cv_bills,
  aicafe_records.cv_card_fees,
  aicafe_records.cv_cash,
  aicafe_records.cv_customer_products,
  aicafe_records.cv_customer_visits,
  aicafe_records.cv_dining_options,
  aicafe_records.cv_discounts,
  aicafe_records.cv_employee_sales,
  aicafe_records.cv_expenses,
  aicafe_records.cv_financial_periods,
  aicafe_records.cv_inventory,
  aicafe_records.cv_item_sales,
  aicafe_records.cv_item_sales_daily,
  aicafe_records.cv_kitchen,
  aicafe_records.cv_labor_entries,
  aicafe_records.cv_menu,
  aicafe_records.cv_menu_product_costs,
  aicafe_records.cv_orders,
  aicafe_records.cv_owner_facts,
  aicafe_records.cv_payments,
  aicafe_records.cv_running_cost_days,
  aicafe_records.cv_running_cost_months,
  aicafe_records.cv_sales_days,
  aicafe_records.cv_sales_hours,
  aicafe_records.cv_sales_live,
  aicafe_records.cv_shifts,
  aicafe_records.cv_staff,
  aicafe_records.cv_staff_clock_entries,
  aicafe_records.cv_toast_records,
  aicafe_records.cv_voids_refunds
restrict;

drop function
  aicafe_records.cv_bills(),
  aicafe_records.cv_card_fees(),
  aicafe_records.cv_cash(),
  aicafe_records.cv_customer_products(),
  aicafe_records.cv_customer_visits(),
  aicafe_records.cv_dining_options(),
  aicafe_records.cv_discounts(),
  aicafe_records.cv_employee_sales(),
  aicafe_records.cv_expenses(),
  aicafe_records.cv_financial_periods(),
  aicafe_records.cv_inventory(),
  aicafe_records.cv_item_sales(),
  aicafe_records.cv_item_sales_daily(),
  aicafe_records.cv_kitchen(),
  aicafe_records.cv_labor_entries(),
  aicafe_records.cv_menu(),
  aicafe_records.cv_menu_product_costs(),
  aicafe_records.cv_orders(),
  aicafe_records.cv_owner_facts(),
  aicafe_records.cv_payments(),
  aicafe_records.cv_running_cost_days(),
  aicafe_records.cv_running_cost_months(),
  aicafe_records.cv_sales_days(),
  aicafe_records.cv_sales_hours(),
  aicafe_records.cv_sales_live(),
  aicafe_records.cv_shifts(),
  aicafe_records.cv_staff(),
  aicafe_records.cv_staff_clock_entries(),
  aicafe_records.cv_toast_records(),
  aicafe_records.cv_voids_refunds()
restrict;

-- Source-only owner directive: derived persisted summaries are not a workforce
-- capability. This removes only scoped projections; physical retirement waits
-- for source cutover and preservation of historical non-reproducible evidence.
drop view aicafe_records.daily_rollups, aicafe_records.hourly_sales_rollup,
  aicafe_records.employee_sales_rollup, aicafe_records.processing_fee_daily_candidates,
  aicafe_records.processing_fee_daily_facts restrict;

-- Existing source tables, histories, revisions, indexes, grants, synchronization,
-- date-aware customer helpers and owner-scoped purchase data are unchanged.
