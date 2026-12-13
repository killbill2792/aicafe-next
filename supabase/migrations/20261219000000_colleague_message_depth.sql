-- The central "has anything changed?" check before a colleague message or staff text wakes anyone
-- (messageCoworker in src/application/workforce.ts). It reads what already exists: who wrote to whom and when.
-- The one new fact is how many replies deep a message is: 0 for a new message, one more than the message it answers.
alter table aicafe_workforce.work_requests add column message_depth smallint not null default 0;
-- "What has reached this employee since?" reads messages by recipient and time.
create index work_requests_messages_to on aicafe_workforce.work_requests (business_id, recipient_id, message_first_attempt_at)
  where kind = 'message';
