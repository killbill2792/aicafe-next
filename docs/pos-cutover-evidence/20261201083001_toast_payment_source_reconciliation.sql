-- Preserve the existing native payment authority expression at the source
-- reconciliation boundary. No screen-shaped JSON, historical summary union,
-- date-event union, new persisted record, or new agent-facing metric.
-- Install before legacy code cutover; retire public.cv_payments only afterward.
set lock_timeout = '5s';
set statement_timeout = '60s';

create view public.toast_payment_reconciliation with (security_invoker=true) as
 with observed as not materialized (
  select r.business_id,r.restaurant_guid,r.business_date,r.id,r.first_seen,r.entity_guid,
   coalesce(case when p.payment->>'guid' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then ((p.payment->>'guid')::uuid)::text end,
    'payment:'||r.run_id::text||':'||r.business_date::text||':'||r.source_page::text||':'||r.source_index::text||':'||
     p.check_index::text||':'||p.payment_index::text) as payment_ref,
   p.payment,p.check_index,p.payment_index
  from public.external_records r
  join public.toast_day_status d using(business_id,restaurant_guid,business_date)
  cross join lateral public.toast_order_payment_members(r.payload) p
  where r.provider='toast' and r.entity='order' and r.superseded_by is null
   and r.source_account=r.restaurant_guid::text
   and (r.source_key=r.entity_guid::text or (r.entity_guid is null and r.source_key=r.capture_key))
   and r.payload_origin in ('provider','historical_provider')
   and d.import_state='imported' and (r.run_id=d.last_import_run_id or r.seen_run_id=d.last_import_run_id)
 ), source_rows as not materialized (
  select distinct on (o.business_id,o.restaurant_guid,o.business_date,o.payment_ref)
   o.business_id,o.restaurant_guid,o.business_date,o.payment_ref,o.id as order_record_id,o.entity_guid as order_guid,
   left(o.payment->>'type',80) as payment_type,left(o.payment->>'cardType',80) as card_type,
   left(o.payment->>'cardEntryMode',80) as card_entry_mode,left(o.payment->>'paymentStatus',80) as payment_status,
   case when jsonb_typeof(o.payment->'amount')='number' then round((o.payment->>'amount')::numeric*100)::bigint end as amount_cents,
   case when jsonb_typeof(o.payment->'originalProcessingFee')='number'
    then round((o.payment->>'originalProcessingFee')::numeric*100)::bigint end as order_fee,
   count(*) over (partition by o.business_id,o.restaurant_guid,o.business_date,o.payment_ref) as matches
  from observed o where o.payment_ref is not null
  order by o.business_id,o.restaurant_guid,o.business_date,o.payment_ref,o.first_seen desc,o.id,o.check_index,o.payment_index
 ), typed as not materialized (
  select p.*, (f.business_id is not null and
    (f.payment_type,f.payment_status,f.amount_cents,f.card_type,f.card_entry_mode) is not distinct from
    (p.payment_type,p.payment_status,p.amount_cents,p.card_type,p.card_entry_mode)) as same_inputs,
   f.original_processing_fee_cents as retained_fee,f.processing_fee_cents as derived_fee,
   f.fee_status as retained_status,f.fee_basis as retained_basis,point.fee as point_fee
  from source_rows p left join public.toast_payment_facts f using(business_id,restaurant_guid,business_date,payment_ref)
  left join lateral (
   select round((r.payload->>'originalProcessingFee')::numeric*100)::bigint as fee
   from public.external_record_links l
   join public.external_records r on (r.business_id,r.provider,r.id)=(l.business_id,l.provider,l.record_id)
   join public.external_resources e on (e.business_id,e.provider,e.source_account,e.resource)=
    (r.business_id,r.provider,r.source_account,r.entity)
   where (l.business_id,l.target_provider,l.target_id)=(p.business_id,'toast',p.order_record_id)
    and l.provider='toast' and l.relation='order_payment' and l.valid_until is null
    and r.source_account=p.restaurant_guid::text and r.entity='orders/v2/payments/{guid}' and r.source_key=p.payment_ref
    and l.evidence->>'payloadSha256'=r.payload_sha256
    and l.evidence->>'amountCents'=p.amount_cents::text
    and p.payment_type='CREDIT' and p.payment_status='CAPTURED'
    and jsonb_typeof(r.payload->'originalProcessingFee')='number'
    and public.external_current_observation(r,e)
   order by l.observed_at desc limit 1
  ) point on true
  where p.matches=1
 ), fees as not materialized (
  select t.*,
   case when t.point_fee is not null then t.point_fee
    when t.same_inputs and t.payment_status='CAPTURED' and t.retained_basis='toast'
     and t.order_fee is null then t.retained_fee else t.order_fee end as original_fee,
   upper(regexp_replace(coalesce(t.payment_type,''),'[^a-zA-Z]','','g')) in ('CASH','GIFTCARD','GIFTCERTIFICATE') as no_card_fee
  from typed t
 ), fee_choice as not materialized (
  select f.*,
   case when f.no_card_fee then 0 when f.original_fee is not null then f.original_fee
    when f.same_inputs and f.retained_status='estimated' then f.derived_fee
    when f.same_inputs and f.retained_basis='cash_or_gift' then f.derived_fee end as selected_fee,
   case when f.no_card_fee then 'cash_or_gift' when f.original_fee is not null then 'toast'
    when f.same_inputs and (f.retained_status='estimated' or f.retained_basis='cash_or_gift') then f.retained_basis
    else 'missing' end as basis
  from fees f
 )
 select p.business_id,p.restaurant_guid,p.business_date,p.payment_ref,
   case when p.amount_cents is null then 'open' else 'actual' end::text as status,
   p.payment_type,p.payment_status,p.card_type,p.card_entry_mode,p.amount_cents,
   p.original_fee as original_processing_fee_cents,p.selected_fee as processing_fee_cents,
   case when p.selected_fee is null then 'missing'
    when p.basis in ('toast','cash_or_gift') then 'actual' else 'estimated' end::text as fee_status,
   p.basis as fee_basis,p.same_inputs and p.original_fee is not distinct from p.retained_fee as fee_write_allowed
 from fee_choice p
 where p.order_guid is not null
 union all
 select f.business_id,f.restaurant_guid,f.business_date,f.payment_ref,
   case when p.matches>1 then 'needs_match' else f.status end,
   f.payment_type,f.payment_status,f.card_type,f.card_entry_mode,f.amount_cents,
   f.original_processing_fee_cents,f.processing_fee_cents,f.fee_status,f.fee_basis,true
 from public.toast_payment_facts f
 left join source_rows p using(business_id,restaurant_guid,business_date,payment_ref)
 where p.matches is distinct from 1;
revoke all on public.toast_payment_reconciliation from public,anon,authenticated;
grant select on public.toast_payment_reconciliation to authenticated,service_role;
comment on view public.toast_payment_reconciliation is
 'Existing committed-source payment identity, current verified point fee, historical fallback and cache-write matching. For source reconciliation only; not a financial screen or agent metric.';
