-- Store only native resource IDs in the existing dispatch receipts, never credentials.
alter table aicafe_workforce.work_requests
  drop constraint work_requests_kind_check,
  add constraint work_requests_kind_check
    check (kind in ('conversation', 'peer', 'routine', 'work', 'agent', 'vault', 'credential'));
