-- What each saved entry means, as an embedding, so a search finds it whatever words were used.
-- Derived from the immutable revision it belongs to, and never shown: it can always be computed again.
create schema if not exists extensions;
create extension if not exists vector with schema extensions;
grant usage on schema extensions to aicafe_workforce_app;
create table aicafe_workforce.cafe_knowledge_meaning (
  business_id uuid not null,
  id uuid not null,
  revision integer not null,
  embedding extensions.vector(1536) not null,
  primary key (business_id,id,revision),
  foreign key (business_id,id,revision) references aicafe_workforce.cafe_knowledge (business_id,id,revision) on delete cascade
);
alter table aicafe_workforce.cafe_knowledge_meaning enable row level security;
revoke all on aicafe_workforce.cafe_knowledge_meaning from public, anon, authenticated, aicafe_business_reader;
grant select, insert on aicafe_workforce.cafe_knowledge_meaning to aicafe_workforce_app;
create policy cafe_knowledge_meaning_application on aicafe_workforce.cafe_knowledge_meaning
  to aicafe_workforce_app
  using (business_id = nullif(current_setting('aicafe.knowledge_business', true),'')::uuid)
  with check (business_id = nullif(current_setting('aicafe.knowledge_business', true),'')::uuid);
