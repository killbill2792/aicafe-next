-- Apply only after verified independent Next source capture and legacy shutdown.
-- Do not require the obsolete #618 fee calculation objects.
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

drop view public.cv_orders, public.cv_item_sales, public.cv_payments,
  public.cv_staff_clock_entries restrict;
-- Source tables, accepted orders, payment facts, labor, fee evidence, coverage,
-- original archives, provider history and native writers remain unchanged.
