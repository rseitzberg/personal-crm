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

-- Only for the made-up demo: a new random password for that role, and the id of the demo's made-up user.
-- The one line it answers goes into the GitHub secret CRM_DEMO_DB. Running this again makes a new password.
create function pg_temp.demo_secret() returns text language plpgsql as $$
declare password text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''); who uuid := (select id from auth.users where email = 'crm@demo.example');
begin
  if who is null then raise exception 'First add the user crm@demo.example under Authentication, Users. Nothing was changed.'; end if;
  execute format('alter role crm_migrator password %L', password);
  return password || ':' || who;
end $$;
select pg_temp.demo_secret() as "Copy this into the GitHub secret CRM_DEMO_DB";
