-- Exact additive DDL candidate, executed only in the disposable verification database.
-- Register through the approved Supabase migration generator before deployment.
create table aicafe_workforce.cafe_knowledge (
  business_id uuid not null references public.businesses(id),
  id uuid not null,
  revision integer not null check (revision > 0),
  contributor_id uuid not null,
  contributor_kind text not null check (contributor_kind in ('employee','owner')),
  author_id uuid not null,
  author text not null check (author in ('employee','owner')),
  subject text not null check (length(subject) > 0),
  topic text not null check (length(topic) > 0),
  lesson text not null check (length(lesson) > 0),
  source text not null check (length(source) > 0),
  concept_ids text[] not null default '{}',
  links jsonb not null default '[]'::jsonb check (jsonb_typeof(links) = 'array'),
  effective_from timestamptz not null,
  effective_until timestamptz,
  retired boolean not null default false,
  recorded_at timestamptz not null default now(),
  primary key (business_id,id,revision),
  check (effective_until is null or effective_until > effective_from)
);
-- An attribution survives removal/replacement of the originating employee.
-- The owning application derives this setting from a locked current grant
-- or current owner membership, and sets it only for that transaction.
alter table aicafe_workforce.cafe_knowledge enable row level security;
revoke all on aicafe_workforce.cafe_knowledge from public, anon, authenticated, aicafe_business_reader;
grant select, insert on aicafe_workforce.cafe_knowledge to aicafe_workforce_app;
create policy cafe_knowledge_application on aicafe_workforce.cafe_knowledge
  to aicafe_workforce_app
  using (business_id = nullif(current_setting('aicafe.knowledge_business', true),'')::uuid)
  with check (business_id = nullif(current_setting('aicafe.knowledge_business', true),'')::uuid);
