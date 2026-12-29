-- A message carries the café's time at which it was first sent. OpenAI takes a retry only with the same key and the same
-- message, so the receipt that admits an input now also says when that first attempt was. Null still means not admitted.
-- The version of the app before this one reads the answer as yes or no, and a time reads as yes.
drop function aicafe_workforce.admit_input(text, text, boolean);
create function aicafe_workforce.admit_input(input_key text, expected text, retry boolean)
returns timestamptz language plpgsql security definer set search_path = '' as $$
begin
  if not retry then
    insert into aicafe_workforce.input_receipts(key_hash, binding) values(input_key, expected)
    on conflict do nothing;
  end if;
  return (select first_attempt from aicafe_workforce.input_receipts where key_hash = input_key
    and binding = expected and first_attempt > clock_timestamp() - interval '24 hours');
end $$;
revoke all on function aicafe_workforce.admit_input(text, text, boolean) from public;
grant execute on function aicafe_workforce.admit_input(text, text, boolean) to aicafe_workforce_app;
