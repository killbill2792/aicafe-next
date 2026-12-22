-- Reuse the owner request receipt and its existing unique key for approved publications.
alter table aicafe_workforce.work_requests
  drop constraint work_requests_kind_check,
  add constraint work_requests_kind_check check (kind in
    ('conversation','peer','routine','work','agent','vault','credential','memory','history','message','email','publication'));
