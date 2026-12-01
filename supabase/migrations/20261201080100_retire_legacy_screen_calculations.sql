-- Apply only after the preceding workforce wrapper retirement and the legacy
-- source runtime handoff and legacy shutdown. Old screen RPCs are no
-- longer a supported interface. Preserve native source functions and tables.
-- The live catalog inventory at the reviewed heads found no native POS writer
-- references to these five functions. Keep payment/accepted-order/line CVs
-- until their remaining post-import source consumers are disconnected.
set lock_timeout = '5s';
set statement_timeout = '60s';

-- Schema presence alone is not runtime handoff evidence. A native Next order
-- receipt must exist for each connected Toast location. The release operator
-- must additionally verify actual provider capture and stop legacy cron/webhook
-- consumers before applying public retirement DDL; no automatic apply on merge.
do $check$
begin
  if to_regclass('public.external_sync_checkpoints') is null then
    raise exception 'Universal source checkpoint store is not installed';
  end if;
  if exists (
    select 1 from public.toast_location_mappings m
    where m.verified_at is not null and not exists (
      select 1 from public.external_sync_checkpoints c
      where c.business_id=m.business_id and c.provider='toast'
        and c.source_account=m.restaurant_guid::text
        and c.resource='order' and c.stream='modified-orders'
        and c.last_complete_at is not null
        and c.last_complete_mode='incremental'
        and c.last_complete_scope ? 'modifiedThrough'
    )
  ) then
    raise exception 'Independent Next source synchronization receipt is missing; do not retire public views';
  end if;
end
$check$;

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
