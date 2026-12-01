-- No webhook traffic has been activated. Keep the durable PGMQ queue and trigger; remove the unsafe transport installed in the preceding migration.
drop function aicafe_workforce.deliver_membership_revocations();
drop extension pg_net;
