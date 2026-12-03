-- Retire only historical sales snapshots proven identical to accepted source rows.
-- No source records, owner facts, fee evidence, operational poll state or grants are removed.
-- Legacy importer is retired; preserve its source-recovery routine but remove the obsolete snapshot call.
set local lock_timeout = '5s';
set local statement_timeout = '60s';
lock table public.employee_sales_rollup, public.hourly_sales_rollup in access exclusive mode;
lock table public.orders, public.employees, public.businesses, public.daily_rollups in share mode;

do $guard$
declare
  old_def text;
  new_def text;
  obsolete_call constant text := 'perform public.pos_rebuild_sales_fact_rollups_v1(p_business_id,p_business_date);';
begin
  if exists (select 1 from public.toast_poll_leases where lease_until > now()) then
    raise exception 'An active provider poll lease prevents legacy snapshot retirement';
  end if;
  if exists (
    select 1 from public.toast_location_mappings m
    where m.verified_at is not null and not exists (
      select 1 from public.external_sync_checkpoints c
      where c.business_id=m.business_id and c.provider='toast'
        and c.source_account=m.restaurant_guid::text and c.resource='order'
        and c.stream='modified-orders' and c.last_complete_mode='incremental'
        and c.last_complete_at is not null and c.last_complete_scope ? 'modifiedThrough'
    )
  ) then raise exception 'Independent Next source receipt is missing'; end if;
  if exists (
    select 1 from (select distinct business_id,business_date from public.employee_sales_rollup) d
    where public.employee_sales_snapshot_matches_accepted(d.business_id,d.business_date) is distinct from true
  ) then raise exception 'Employee sales snapshot contains unmatched historical evidence'; end if;
  if exists (
    select 1 from (select distinct business_id,business_date from public.hourly_sales_rollup) d
    where public.hourly_sales_snapshot_matches_accepted(d.business_id,d.business_date) is distinct from true
  ) then raise exception 'Hourly sales snapshot contains unmatched historical evidence'; end if;

  -- The live legacy import routine still calls the old deletion-only snapshot helper.
  -- Remove that single exact call; keep all other source recovery behavior and existing ACL.
  select pg_get_functiondef('public.toast_import_day(uuid,uuid,uuid,date,jsonb,jsonb,uuid)'::regprocedure) into old_def;
  new_def := replace(old_def, obsolete_call, '');
  if length(old_def)-length(new_def) <> length(obsolete_call) then
    raise exception 'Legacy import source changed: expected exactly one obsolete snapshot call';
  end if;
  execute new_def;
end
$guard$;

drop view public.cv_employee_sales, public.cv_sales_hours,
  u3_research.employee_sales_rollup, u3_research.hourly_sales_rollup restrict;
drop function u3_research_private.committed_employee_sales(date),
  u3_research_private.committed_sales_hours(date) restrict;
drop function public.employee_sales_for_day(uuid,date), public.sales_hours_for_day(uuid,date),
  public.pos_rebuild_sales_fact_rollups_v1(uuid,date),
  public.employee_sales_snapshot_matches_accepted(uuid,date),
  public.hourly_sales_snapshot_matches_accepted(uuid,date),
  public.accepted_employee_sales_for_day(uuid,date),
  public.accepted_sales_hours_for_day(uuid,date) restrict;
drop table public.employee_sales_rollup, public.hourly_sales_rollup restrict;
