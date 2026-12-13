-- An employee's authority version changes only when what authorizes the employee changes.
-- The employees row also records the employee's current standing work session, which is renewed
-- after every run; that renewal and the cosmetic appearance must not read as an authority change.
-- A counter, unlike a comparison of field values, still changes across a pause and reactivation.
alter table aicafe_workforce.employees add column authority_version bigint not null default 0;

create function aicafe_workforce.employee_authority_version() returns trigger
language plpgsql set search_path = '' as $version$
begin
  if (new.business_id, new.authorized_by, new.name, new.role, new.objectives, new.autonomous, new.state, new.grant_digest, new.agent_id)
     is distinct from
     (old.business_id, old.authorized_by, old.name, old.role, old.objectives, old.autonomous, old.state, old.grant_digest, old.agent_id) then
    new.authority_version := old.authority_version + 1;
  else
    new.authority_version := old.authority_version;
  end if;
  return new;
end $version$;

create trigger employee_authority_version before update on aicafe_workforce.employees
  for each row execute function aicafe_workforce.employee_authority_version();
