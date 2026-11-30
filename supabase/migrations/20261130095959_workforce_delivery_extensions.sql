-- Supabase-native delivery capabilities on the existing project. Vault is already installed.
create extension if not exists pgmq;
create extension if not exists pg_net;
create extension if not exists pg_cron;
