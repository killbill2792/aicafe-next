-- One kind of receipt for everything the owner approves (docs/owner-requests.md), so a new service needs no migration.
-- Emails and posts approved before this keep their own kinds.
alter table aicafe_workforce.work_requests
  drop constraint work_requests_kind_check,
  add constraint work_requests_kind_check check (kind in
    ('conversation','peer','routine','work','agent','vault','credential','memory','history','message','email','publication','action'));
