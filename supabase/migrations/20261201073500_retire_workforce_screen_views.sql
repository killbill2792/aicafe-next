-- Retire AI Cafe Next's screen-derived interface, not the shared source schema.
-- Native SQL remains available through the existing tenant/owner-scoped relations.
-- Do not edit or drop public.cv_*: the legacy POS post-import rollup still uses them.
-- Purchasing and bounded customer evidence functions retain their existing owner RLS.
set lock_timeout = '5s';
set statement_timeout = '60s';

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

-- Existing source tables, histories, revisions, indexes, grants, synchronization,
-- date-aware customer helpers and owner-scoped purchase data are unchanged.
