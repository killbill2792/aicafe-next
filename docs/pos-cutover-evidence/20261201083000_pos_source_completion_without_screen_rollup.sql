-- Preserve existing POS source completion/coverage without recomputing
-- screen costs. This overload reuses the already deployed native fee writer.
-- The 3-argument contract remains available during staged deployment.
set lock_timeout = '5s';
set statement_timeout = '60s';

create function public.pos_refresh_daily_fees(
  p_business_id uuid, p_business_date date, p_provider text, p_sales_covered boolean
) returns void language plpgsql security invoker set search_path = pg_catalog, public as $$
begin
  -- The existing routine enforces owner/service authorization and native
  -- serialization of source fee candidate updates.
  if p_provider is null then
    -- CSV and guarded pilot promotion already own their fee evidence.
    if current_user not in ('postgres','service_role') and not public.scheduling_is_owner(p_business_id) then
      raise exception 'POS source completion requires café owner' using errcode='42501';
    end if;
  else
    perform public.pos_refresh_daily_fees(p_business_id,p_business_date,p_provider);
  end if;

  -- Same accepted-order and line eligibility as the native Toast day writer.
  -- The existing daily row is still the durable day-coverage receipt for
  -- historical readers. Do not calculate or replace ingredient or wage costs.
  with accepted as materialized (
    select id,net_sales_cents from public.orders
    where business_id=p_business_id and business_date=p_business_date
      and toast_excluded is not true and superseded_by is null
  ), totals as (
    select coalesce(sum(net_sales_cents),0)::bigint as net_sales_cents,
           count(*)::integer as orders_count,
           coalesce((select sum(l.quantity) from public.order_lines l
             join accepted a on a.id=l.order_id where not l.voided),0)::integer as drinks_count
    from accepted
  )
  insert into public.daily_rollups as d (
    business_id,business_date,net_sales_cents,orders_count,drinks_count,
    ingredients_cents,staff_wages_cents,staff_tax_cents,card_fees_cents,
    voids_cents,sales_data_status,labor_wage_status,card_fees_status
  )
  select p_business_id,p_business_date,t.net_sales_cents,t.orders_count,t.drinks_count,
         0,null,null,coalesce(f.amount_cents,0),0,
         case when p_sales_covered then 'actual' else 'missing' end,
         'missing',coalesce(f.status,'missing')
  from totals t left join public.processing_fee_daily_facts f
    on f.business_id=p_business_id and f.business_date=p_business_date
  -- A staff-only/incomplete window must not erase non-reproducible saved history.
  where p_sales_covered or t.orders_count>0
  on conflict (business_id,business_date) do update
    set net_sales_cents=excluded.net_sales_cents,orders_count=excluded.orders_count,
        drinks_count=excluded.drinks_count,
        sales_data_status=case when excluded.sales_data_status='actual' or d.sales_data_status='actual'
                               then 'actual' else 'missing' end;
  -- Existing Toast coverage protection trigger still governs any overlapping
  -- historical source dates. Missing costs on new rows are not actual zero.
end;
$$;
revoke all on function public.pos_refresh_daily_fees(uuid,date,text,boolean) from public,anon,authenticated;
grant execute on function public.pos_refresh_daily_fees(uuid,date,text,boolean) to authenticated,service_role;
