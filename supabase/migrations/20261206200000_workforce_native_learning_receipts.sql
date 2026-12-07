-- Native OpenAI learning resources reuse existing dispatch receipts; no note or transcript content is stored here.
alter table aicafe_workforce.work_requests
  drop constraint work_requests_kind_check,
  add constraint work_requests_kind_check
    check (kind in ('conversation', 'peer', 'routine', 'work', 'agent', 'vault', 'credential', 'memory', 'history'));
