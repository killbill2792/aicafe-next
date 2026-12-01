-- TEST ONLY: exact public retirement DDL from AI Cafe Next PR #14 at 0887898e0ad4873e0b1d6bcf41773dd579864a2e.
-- Called from existing transactional source tests; never apply to hosted database.
-- The Next-only scoped-wrapper migration is verified separately in Next, not installed by legacy.

-- supabase/migrations/20261201080100_retire_legacy_screen_calculations.sql blob ce9b6a6eb285380a21854670bc70d8374a36f8e9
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


-- supabase/migrations/20261201083100_retire_shared_pos_screen_views.sql blob 7e9373325bfc7e1f55db64b3621a626d776bf7e4
-- Run only after legacy aicafe PR #617 source migration AND application cutover.
-- The preceding workforce and legacy screen function retirements must be applied.
-- Guard the source contracts even if an operator runs this migration out of order.
set lock_timeout = '5s';
set statement_timeout = '60s';

do $check$
begin
  if to_regclass('public.toast_payment_reconciliation') is null
    or to_regprocedure('public.pos_refresh_daily_fees(uuid,date,text,boolean)') is null then
    raise exception 'Install and verify the independent POS source completion paths before retiring shared screen views';
  end if;
end
$check$;

drop view public.cv_orders, public.cv_item_sales, public.cv_payments,
  public.cv_staff_clock_entries restrict;
-- Source tables, accepted orders, payment facts, labor, fee evidence, coverage,
-- original archives, provider history and native writers remain unchanged.

