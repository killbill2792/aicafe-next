-- Which responsibilities from AI Cafe's library an owner has switched on for an employee, and the owner's own
-- responsibilities ("Add your own"). No row means off: every library card starts off. The card text lives in Git
-- (lib/luna/workforce/responsibility-library.ts); an owner's own responsibility keeps its words here.
create table aicafe_workforce.responsibility_switches (
  business_id uuid not null references public.businesses(id),
  employee_id uuid not null references aicafe_workforce.employees(id) on delete cascade,
  card_id text not null check (card_id ~ '^AICAFE:[a-z0-9-]{1,64}$'),
  active boolean not null default false,
  -- Only an owner's own responsibility (AICAFE:own-<uuid>) has words of its own.
  title text check (length(title) between 1 and 80),
  instructions text check (length(instructions) between 1 and 600),
  changed_by uuid not null,
  changed_at timestamptz not null default now(),
  primary key (business_id, employee_id, card_id),
  check ((card_id like 'AICAFE:own-%') = (title is not null and instructions is not null))
);
alter table aicafe_workforce.responsibility_switches enable row level security;
revoke all on aicafe_workforce.responsibility_switches from public, anon, authenticated, aicafe_business_reader;
grant select, insert, update on aicafe_workforce.responsibility_switches to aicafe_workforce_app;
create policy workforce_application on aicafe_workforce.responsibility_switches
  to aicafe_workforce_app using (true) with check (true);
