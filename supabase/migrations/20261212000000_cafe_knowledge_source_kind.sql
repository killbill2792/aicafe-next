-- A café's source map: where it keeps each kind of business information (a system,
-- file, site or person), linked to the exact location. Extends the existing kinds;
-- existing rows are unchanged.
alter table aicafe_workforce.cafe_knowledge
  drop constraint cafe_knowledge_kind_check,
  add constraint cafe_knowledge_kind_check check (kind in ('fact','decision','playbook','source'));
