-- Optional, immutable provenance on the existing scoped contribution. Prior records stay unchanged.
alter table aicafe_workforce.cafe_knowledge add column evidence jsonb
  check (evidence is null or jsonb_typeof(evidence) = 'object');
