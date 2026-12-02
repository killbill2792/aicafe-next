-- Remove legacy calculated-metric queue after its target tables were retired.
-- Preserve original source correction, payment evidence, and Next source cron.
set local lock_timeout = '5s';
set local statement_timeout = '30s';
do $guard$
declare
  def text;
  changed text;
  a int;
  b int;
begin
  if to_regclass('public.daily_rollups') is not null then raise exception 'Financial summary retirement must precede refresh queue retirement'; end if;
  select pg_get_functiondef('public.pos_relink_toast_lines(uuid,uuid,date)'::regprocedure) into def;
  a:=strpos(def,'with settled as (');
  b:=strpos(def,'if v_date is null and v_failed_at is not null then');
  if a=0 or b<=a or strpos(substr(def,a,b-a),'insert into public.toast_rollup_refresh_jobs')=0 then
    raise exception 'Unexpected source relink queue contract'; end if;
  changed:=substr(def,1,a-1)||$replacement$update public.toast_day_status s set relink_pending_generation=null
  where s.business_id=p_business_id and s.restaurant_guid=p_restaurant_guid
   and (v_date is null or s.business_date=v_date)
   and s.relink_pending_generation=any(v_generations);
 $replacement$||substr(def,b);
  if changed ~* '\mtoast_rollup_refresh_jobs\M' then raise exception 'Remaining relink queue reference'; end if;
  execute changed;

  select pg_get_functiondef('public.toast_apply_verified_payment_fee(uuid,uuid,uuid,uuid,bigint,bigint)'::regprocedure) into def;
  a:=strpos(def,'insert into public.toast_rollup_refresh_jobs');
  b:=strpos(def,'return true;');
  if a=0 or b<=a or strpos(substr(def,a,b-a),'on conflict(business_id,business_date) do update')=0 then
    raise exception 'Unexpected verified-payment queue contract'; end if;
  changed:=substr(def,1,a-1)||substr(def,b);
  if changed ~* '\mtoast_rollup_refresh_jobs\M' then raise exception 'Remaining payment queue reference'; end if;
  execute changed;
end
$guard$;
drop trigger toast_queue_costs_after_import on public.toast_day_status;
drop function public.toast_enqueue_rollup_refresh(),
 public.toast_ack_rollup_refresh(uuid,date,uuid),
 public.toast_defer_rollup_refresh(uuid,date,uuid,text),
 public.toast_queue_attendance_repair(uuid,uuid,integer) restrict;
drop table public.toast_rollup_refresh_jobs restrict;
