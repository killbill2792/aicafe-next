-- Finish the source-only financial retirement from PR #14.
-- Keep original orders, lines, payment/void facts, rate plans, history, owner facts,
-- customer authorization and the live Next polling infrastructure.
set local lock_timeout = '5s';
set local statement_timeout = '60s';
lock table public.daily_rollups, public.processing_fee_daily_candidates, public.processing_fee_daily_facts in access exclusive mode;
lock table public.orders, public.toast_void_facts, public.toast_payment_facts, public.processing_fee_rate_plans in share mode;
do $guard$
declare
  def text;
  changed text;
  a integer;
  b integer;
  old_join constant text := E'from checks c left join check_costs cc on cc.business_id=c.business_id and cc.restaurant_ref=c.restaurant_ref\n   and cc.order_ref=c.order_ref and cc.business_date=c.business_date and cc.check_ref=c.check_ref';
begin
  if exists(select 1 from public.toast_location_mappings m where m.verified_at is not null and not exists(
    select 1 from public.external_sync_checkpoints c where c.business_id=m.business_id and c.provider='toast'
      and c.source_account=m.restaurant_guid::text and c.resource='order' and c.stream='modified-orders'
      and c.last_complete_mode='incremental' and c.last_complete_at is not null and c.last_complete_scope ? 'modifiedThrough'
  )) then raise exception 'Independent Next source receipt missing'; end if;
  if exists(select 1 from public.daily_rollups d left join (
    select business_id,business_date,sum(net_sales_cents)::bigint net,count(*) n
    from public.orders where toast_excluded is not true and superseded_by is null group by 1,2
  ) o using(business_id,business_date) where d.net_sales_cents is distinct from o.net or d.orders_count is distinct from o.n) then
    raise exception 'Unmatched daily sales snapshot'; end if;
  if exists(select 1 from public.daily_rollups d where d.staff_tax_source is distinct from 'system_estimate' or d.staff_tax_status is distinct from 'estimated') then
    raise exception 'Unique actual daily tax evidence requires preservation'; end if;
  if exists(select 1 from public.daily_rollups d left join (
    select business_id,void_business_date,sum(amount_cents)::bigint total from public.toast_void_facts group by 1,2
  ) v on v.business_id=d.business_id and v.void_business_date=d.business_date
  where d.voids_status='complete' and (d.voids_source is distinct from 'toast' or d.voids_cents is distinct from coalesce(v.total,0))) then
    raise exception 'Unmatched certified void evidence'; end if;
  if exists(select 1 from public.processing_fee_daily_facts d left join (
    select business_id,business_date,sum(processing_fee_cents)::bigint total from public.toast_payment_facts where fee_status='actual' group by 1,2
  ) p using(business_id,business_date) where d.source_type is distinct from 'connected_pos_actual' or d.status is distinct from 'actual' or d.amount_cents is distinct from p.total) then
    raise exception 'Unmatched actual daily payment-fee summary'; end if;
  if exists(select 1 from public.processing_fee_daily_candidates c where c.source_type not in ('connected_pos_actual','owner_confirmed_estimate') or
    (c.metadata ? 'planId' and not exists(select 1 from public.processing_fee_rate_plans p where p.business_id=c.business_id and p.id::text=c.metadata->>'planId'))) then
    raise exception 'Unknown fee evidence or missing owner rate plan'; end if;
  if exists(select 1 from public.processing_fee_daily_candidates c left join (
    select business_id,business_date,sum(processing_fee_cents)::bigint total from public.toast_payment_facts where fee_status='actual' group by 1,2
  ) p using(business_id,business_date) where c.source_type='connected_pos_actual' and c.amount_cents is distinct from p.total) then
    raise exception 'Unmatched actual daily fee candidate'; end if;
  if exists(select 1 from (select business_id,min(business_date) lo,max(business_date) hi from public.daily_rollups group by 1) r
     cross join lateral public.ai_historical_ingredient_cost_items(r.business_id,r.lo,r.hi)) then
    raise exception 'Nonempty legacy recipe-cost proof must be preserved'; end if;

  -- PR #14 retained bounded customer evidence. Remove only its empty legacy
  -- cost-proof branch; existing return columns honestly remain unknown (NULL).
  -- Preserve the function signature, ownership, ACL, and all non-cost logic.
  select pg_get_functiondef('public.customer_visits_for(uuid,date,date)'::regprocedure) into def;
  a:=strpos(def,', historical_costs as materialized (');
  b:=strpos(def,', coverage as (');
  if a=0 or b<=a then raise exception 'Unexpected customer cost CTE contract'; end if;
  changed:=substr(def,1,a-1)||substr(def,b);
  if strpos(changed,old_join)=0 then raise exception 'Unexpected customer cost join'; end if;
  changed:=replace(changed,old_join,'from checks c');
  a:=strpos(changed,'case when count(cc.cost_micros)=count(*)');
  b:=strpos(changed,'end recipe_cost');
  if a=0 or b<=a then raise exception 'Unexpected customer cost result'; end if;
  changed:=substr(changed,1,a-1)||'null::bigint recipe_cost'||substr(changed,b+length('end recipe_cost'));
  if changed ~* '\m(historical_costs|check_costs|cost_micros|customer_historical_recipe_cost_items)\M' then
    raise exception 'Unexpected remaining customer cost dependency'; end if;
  execute changed;

  -- Keep closeout coverage/recovery invalidation; only its daily metric write is retired.
  select pg_get_functiondef('public.toast_invalidate_on_closeout_change()'::regprocedure) into def;
  a:=strpos(def,'update public.daily_rollups set');
  b:=strpos(def,'delete from public.toast_void_repull_coverage');
  if a=0 or b<=a then raise exception 'Unexpected closeout trigger contract'; end if;
  changed:=substr(def,1,a-1)||substr(def,b);
  if changed ~* '\mdaily_rollups\M' then raise exception 'Remaining closeout rollup dependency'; end if;
  execute changed;
end
$guard$;
drop trigger toast_void_amount_changed on public.toast_void_facts;
drop view u3_research.daily_rollups restrict;
drop function
  public.customer_historical_recipe_cost_items(uuid,date,date),
  public.read_historical_ingredient_cost_proof(uuid,date,date),
  public.ai_historical_ingredient_cost_items(uuid,date,date),
  public.p1_authoritative_source_snapshot(uuid),
  public.pantry_usage_sales_evidence(uuid,date,date),
  public.supervisor_checked_order_refunds(uuid,date,date),
  public.pos_refresh_daily_fees(uuid,date,text),
  public.set_processing_fee_candidate_eligibility(uuid,date,text,text,boolean),
  public.upsert_processing_fee_daily_candidate(uuid,date,bigint,text,text,text,text,jsonb),
  public.refresh_processing_fee_daily_fact(uuid,date),
  public.toast_answer_first_import_check(uuid,text,date[],text),
  public.toast_set_day_owner_flag(uuid,uuid,date,boolean,text),
  public.toast_use_canonical_order_coverage(uuid,uuid,date),
  public.toast_checkpoint_repull_scan_page(uuid,uuid,date,timestamptz,timestamptz,timestamptz,timestamptz,integer,boolean,jsonb),
  public.toast_commit_repull_scan_window(uuid,uuid,date,jsonb,timestamptz,timestamptz),
  public.toast_commit_repull_scan(uuid,uuid,date,jsonb,timestamptz),
  public.toast_certify_day_voids(uuid,date),
  public.toast_commit_revision_day(uuid,uuid,uuid,date,jsonb,jsonb,uuid,text,uuid,jsonb),
  public.toast_import_day(uuid,uuid,uuid,date,jsonb,jsonb,uuid),
  public.toast_commit_canonical_order_page(uuid,uuid,uuid,timestamptz,timestamptz,integer,jsonb,boolean,date,jsonb),
  public.toast_ingest_order_revisions(uuid,uuid,jsonb),
  public.toast_invalidate_changed_void_day(),
  public.toast_requeue_failed(uuid,uuid),
  public.toast_queue_backfill(uuid,uuid,date,date),
  public.toast_mark_day_failed(uuid,uuid,date,uuid,text),
  public.toast_record_day_error(uuid,uuid,uuid,date,text,boolean,boolean)
restrict;
drop table public.daily_rollups, public.processing_fee_daily_candidates, public.processing_fee_daily_facts restrict;
drop function public.toast_guard_daily_sales_coverage() restrict;
