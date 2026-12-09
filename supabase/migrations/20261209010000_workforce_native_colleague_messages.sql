-- Native PGMQ holds transport input until positive native delivery.
-- Existing work_requests remains the identity/authorization receipt.
alter table aicafe_workforce.work_requests
  drop constraint work_requests_kind_check,
  add constraint work_requests_kind_check check (kind in ('conversation','peer','routine','work','agent','vault','credential','memory','history','message')),
  add column message_source_session_id text,
  add column message_target_session_id text,
  add column message_status text check (message_status in ('queued','submitted','delivered','rejected','uncertain')),
  add column message_first_attempt_at timestamptz;
alter table aicafe_workforce.work_requests add constraint workforce_message_receipt_shape check (
  (kind = 'message' and message_source_session_id is not null and message_target_session_id is not null and message_status is not null)
  or (kind <> 'message' and message_source_session_id is null and message_target_session_id is null and message_status is null and message_first_attempt_at is null)
);
select pgmq.create('aicafe_colleague_messages');
create function aicafe_workforce.enqueue_colleague_message(payload jsonb)
returns void language plpgsql security definer set search_path = ''
as $$ begin perform pgmq.send('aicafe_colleague_messages', payload); end; $$;
create function aicafe_workforce.claim_colleague_messages(filter jsonb)
returns table (receipt text, payload jsonb) language sql security definer set search_path = ''
as $$ select msg_id::text, message from pgmq.read('aicafe_colleague_messages',120,10,filter); $$;
create function aicafe_workforce.finish_colleague_message(receipt bigint, defer_delivery boolean)
returns void language plpgsql security definer set search_path = ''
as $$ begin
  if defer_delivery then perform pgmq.set_vt('aicafe_colleague_messages',receipt,5);
  else perform pgmq.delete('aicafe_colleague_messages',receipt); end if;
end; $$;
revoke all on function aicafe_workforce.enqueue_colleague_message(jsonb), aicafe_workforce.claim_colleague_messages(jsonb), aicafe_workforce.finish_colleague_message(bigint,boolean) from public;
grant execute on function aicafe_workforce.enqueue_colleague_message(jsonb), aicafe_workforce.claim_colleague_messages(jsonb), aicafe_workforce.finish_colleague_message(bigint,boolean) to aicafe_workforce_app;
