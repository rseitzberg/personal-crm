-- Run once per database, before the migrations, by its admin. Local Supabase runs it by itself.
-- The CRM gets two schemas and one role that owns them and can reach nothing else, so it can live beside other apps.
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'crm_migrator') then
    create role crm_migrator login nosuperuser nocreatedb nocreaterole noinherit noreplication nobypassrls connection limit 5;
  end if;
  execute format('grant crm_migrator to %I', current_user);
end $$;
create schema if not exists crm authorization crm_migrator;
create schema if not exists crm_api authorization crm_migrator;
revoke all on schema crm, crm_api from public, anon, authenticated, service_role;
alter default privileges for role crm_migrator revoke execute on functions from public;
alter role crm_migrator set statement_timeout = '30s';
alter role crm_migrator set lock_timeout = '5s';
