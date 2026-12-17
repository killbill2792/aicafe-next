-- Reuse the existing session receipt, RLS, deletion lifecycle and native ID
-- index. The cached value contains an encrypted fingerprint and optional display title are stored.
-- No owner requests, approval payloads, chat history or new access grants.
alter table aicafe_workforce.work_requests add column idle_reading text;

-- One disposable warm-up marker per existing owner with more than one
-- page of historical receipts. New chats do not enqueue any background work.
-- An empty string is never a valid ciphertext. Updating this column cannot
-- fire the activity trigger (which watches native_id).
with existing as (
  select business_id, requester_id, min(native_id) as first_session
  from aicafe_workforce.work_requests
  where kind in ('conversation','work') and native_id is not null
  group by business_id, requester_id having count(*) > 32
)
update aicafe_workforce.work_requests as r set idle_reading=''
from existing where r.native_id=existing.first_session;

create index pending_idle_reading on aicafe_workforce.work_requests (business_id,requester_id)
  where idle_reading='';
