-- Learning state for shared café knowledge: what kind of entry it is, how far it
-- is trusted, and which role's playbook it belongs to. Additive; existing rows
-- keep their meaning (owner contributions are confirmed, employee ones proposed).
alter table aicafe_workforce.cafe_knowledge
  add column kind text not null default 'fact' check (kind in ('fact','decision','playbook')),
  add column status text not null default 'proposed' check (status in ('proposed','confirmed','contradicted')),
  add column role text check (role is null or length(role) > 0);
update aicafe_workforce.cafe_knowledge set status = 'confirmed' where author = 'owner';
