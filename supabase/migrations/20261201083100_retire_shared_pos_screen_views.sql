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
