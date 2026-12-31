-- One lasting record for each piece of work, among the requests it is made of, so that every job ends with a known
-- result, whoever and however many sessions worked on it. Its status changes as the work goes on; what was learned from
-- it stays in café knowledge. Requests name the job they serve, and clearing up a request never removes the job.
alter table aicafe_workforce.work_requests
  add column job_id uuid,
  add column job_status text,
  add column job jsonb,
  add column job_at timestamptz,
  add column job_settled_at timestamptz,
  drop constraint work_requests_kind_check,
  add constraint work_requests_kind_check check (kind in
    ('conversation','peer','routine','work','agent','vault','credential','memory','history','message','email','publication','action','job')),
  add constraint work_requests_job_shape check (case when kind = 'job'
    then job_status is not null and job is not null and job_at is not null and native_id is null and job_id is null
      and job_status in ('scheduled','in_progress','waiting','blocked','completed','refused','not_started','declined','failed','no_longer_needed','unknown')
      and (job_settled_at is null) = (job_status in ('scheduled','in_progress','waiting','blocked'))
    else job_status is null and job is null and job_at is null and job_settled_at is null end);
create index work_requests_open_jobs on aicafe_workforce.work_requests (business_id, recipient_id, job_at)
  where kind = 'job' and job_settled_at is null;
create index work_requests_jobs on aicafe_workforce.work_requests (business_id, job_at) where kind = 'job';
create index work_requests_of_job on aicafe_workforce.work_requests (business_id, job_id) where job_id is not null;
-- When the owner's own responsibility is due, as they stated it, such as {"every":"week"}. Nothing means when it comes up.
alter table aicafe_workforce.responsibility_switches
  add column due jsonb check (jsonb_typeof(due) = 'object');
