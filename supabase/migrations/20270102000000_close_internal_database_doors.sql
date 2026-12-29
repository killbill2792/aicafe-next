-- Supabase's security check of Dec 29, 2026: what only the database itself or the server uses was open to anyone with the
-- app's public key. Nothing is deleted and no data changes. All of these were made by the older app's migrations, so one that
-- does not exist here is passed over.
--
-- public.is_member(uuid) stays as it is. 77 access rules ask it who may read a table, 66 of them for every role, so without
-- the right to call it a visitor's request would end in an error instead of an empty answer. It says only whether the
-- person asking belongs to a café, and answers no to anyone who is not signed in.
do $close$
declare
  name text;
  found regprocedure;
begin
  -- Trigger functions. PostgreSQL asks for the right to run one when a trigger is created, never when it fires.
  foreach name in array array[
    'public.guard_ai_notification_consent()',
    'public.guard_ai_team_rule_update()',
    'public.supervisor_close_vendor_priority_on_report()',
    'public.supervisor_lock_vendor_order_on_report()',
    'public.supervisor_vendor_gmail_receipt_verified()',
    'public.toast_archive_page_trigger()',
    'public.toast_archive_stage_trigger()',
    'public.toast_supersede_non_toast_order()',
    'public.touch_ai_thread_on_message_insert()'
  ] loop
    found := to_regprocedure(name);
    if found is null then raise notice 'Not here: %', name; continue; end if;
    execute format('revoke execute on function %s from public, anon, authenticated', found);
  end loop;

  -- Their bodies already name the schema of all they use, so an empty search path changes no result.
  foreach name in array array[
    'public.toast_provisional_dollars_to_cents(jsonb)',
    'public.toast_committed_sales_orders(uuid,date)',
    'public.toast_committed_order_body(uuid,text,date)'
  ] loop
    found := to_regprocedure(name);
    if found is null then raise notice 'Not here: %', name; continue; end if;
    execute format('alter function %s set search_path = ''''', found);
  end loop;

  -- Clock times and wages. It showed them only to the café's owner, but read them with its creator's rights. No app
  -- reads it as a signed-in person any more. The server still can, with its own rights.
  if to_regclass('public.toast_staged_labor_evidence') is null then
    raise notice 'Not here: public.toast_staged_labor_evidence';
  else
    alter view public.toast_staged_labor_evidence set (security_invoker = true);
    revoke all on public.toast_staged_labor_evidence from public, anon, authenticated;
  end if;
end
$close$;
