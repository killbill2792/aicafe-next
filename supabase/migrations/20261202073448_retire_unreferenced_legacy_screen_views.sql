-- Retire the remaining legacy screen projections that have no source/reader dependency.
-- customer_products and customer_visits remain until their scoped function return types
-- are safely retired; they are not part of this migration. No original data is deleted.
set local lock_timeout = '5s';
set local statement_timeout = '60s';
do $guard$
begin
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
end
$guard$;
drop view public.cv_bills, public.cv_card_fees, public.cv_cash,
  public.cv_dining_options, public.cv_discounts, public.cv_expenses, public.cv_kitchen,
  public.cv_labor_entries, public.cv_menu, public.cv_menu_product_costs,
  public.cv_owner_facts, public.cv_sales_days, public.cv_sales_live, public.cv_shifts,
  public.cv_staff, public.cv_toast_records, public.cv_voids_refunds restrict;
