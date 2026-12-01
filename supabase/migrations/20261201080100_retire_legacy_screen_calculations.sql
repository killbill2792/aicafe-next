-- Apply only after the preceding workforce wrapper retirement and the legacy
-- scheduled intelligence cutover (aicafe PR #617). Old screen RPCs are no
-- longer a supported interface. Preserve native source functions and tables.
-- The live catalog inventory at the reviewed heads found no native POS writer
-- references to these five functions. Keep payment/accepted-order/line CVs
-- until their remaining post-import source consumers are disconnected.
set lock_timeout = '5s';
set statement_timeout = '60s';

drop view public.cv_financial_periods restrict;
drop view public.cv_running_cost_days restrict;
drop view public.cv_running_cost_months restrict;

-- financial_periods_as_of itself called running_cost_lines_for_month.
drop function public.financial_periods_as_of(uuid,date,date,date) restrict;
drop function public.running_cost_lines_for_month(uuid,date,date) restrict;
drop function public.initiative_daily_order_sales_proof(uuid,date) restrict;
drop function public.inventory_evidence_for(uuid,date,date) restrict;
drop function public.menu_item_quantities_sold(uuid,date,date) restrict;

drop view public.cv_inventory restrict;
drop view public.cv_item_sales_daily restrict;
-- No CASCADE, table/row deletion, original-provider or source-writer change.
