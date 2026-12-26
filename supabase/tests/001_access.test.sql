-- Who can see and change what. Made-up data only.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select * from no_plan();

-- Every table and view, including ones added later
select is_empty($$
  select c.relname from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and not c.relrowsecurity
$$, 'every table has row-level security');
select is_empty($$
  select c.relname from pg_class c
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm')
    and has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate')
    and c.relname <> 'init_state'
$$, 'a signed-out request can open no table or view');
select is_empty($$
  select p.oid::regprocedure from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.prosecdef
    and has_function_privilege('anon', p.oid, 'execute') and p.proname <> 'is_initialized'
$$, 'a signed-out request can run no function with extra rights');
select is_empty($$
  select p.oid::regprocedure from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.proname like 'google\_%'
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
$$, 'only the server can run the Google copy');
select ok(not has_schema_privilege('authenticated', 'private', 'usage')
  or not has_table_privilege('authenticated', 'private.google_account_secrets', 'select'), 'the Google sign-in is out of reach');
select is_empty($$ select 1 from pg_roles where rolname = 'mcp_authenticator' $$, 'the unused assistant login is gone');

-- Sign-up
select throws_ok($$
  insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000ff', 'stranger@example.test')
$$, 'P0001', 'Sign up is not allowed', 'the first person to come along cannot become the owner');

insert into user_invitations values ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002');
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-000000000001', 'owner@example.test'),
  ('00000000-0000-4000-8000-000000000002', 'former@example.test');
select is((select administrator from sales where email = 'owner@example.test'), true, 'the invited owner is the administrator');
select is((select administrator from sales where email = 'former@example.test'), false, 'a later account is not');
select is_empty('select 1 from user_invitations', 'an invitation works once');
update sales set first_name = 'Ada' where email = 'owner@example.test';
update auth.users set last_sign_in_at = now() where email = 'owner@example.test';
select is((select first_name from sales where email = 'owner@example.test'), 'Ada', 'signing in keeps the name');
update sales set disabled = true where email = 'former@example.test';

insert into companies (name) values ('Sample Heating Co');
insert into contacts (first_name, last_name, email_jsonb) values ('Ada', 'Sample', '[{"email": "Ada@Example.test", "type": "Work"}]');
insert into google_accounts (label) values ('Made-up account');

-- Signed out
set local role anon;
select throws_ok('select * from contacts', '42501', null, 'signed out: no contacts');
select throws_ok('select * from google_contacts', '42501', null, 'signed out: no Google records');
select throws_ok($$ insert into contacts (first_name) values ('x') $$, '42501', null, 'signed out: no writing');
reset role;

-- An account that was switched off, whose session still works
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000000002", "role": "authenticated"}', true);
select is_empty('select 1 from contacts', 'switched off: sees no contacts');
select is_empty('select 1 from contacts_summary', 'switched off: nor through a view');
select is_empty('select 1 from activity_log', 'switched off: nor in the activity log');
select is_empty('select 1 from sales', 'switched off: sees no users');
select is_empty('select 1 from google_accounts', 'switched off: sees no Google account');
select throws_ok($$ insert into contacts (first_name) values ('x') $$, '42501', null, 'switched off: cannot write');

-- A valid session that belongs to nobody in the CRM
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000aa", "role": "authenticated"}', true);
select is_empty('select 1 from contacts', 'stranger: sees no contacts');

-- The owner
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000000001", "role": "authenticated"}', true);
select is((select count(*)::int from contacts), 1, 'owner: sees contacts');
select is((select count(*)::int from sales), 2, 'owner: sees users');
select is((select email_jsonb #>> '{0,email}' from contacts), 'ada@example.test', 'emails are saved in lower case');
select is((select avatar from contacts), null, 'saving a contact looks nothing up outside');
select throws_ok($$ update google_accounts set status = 'connected' $$, '42501', null, 'owner: cannot change the Google record by hand');
select throws_ok('select * from private.google_account_secrets', '42501', null, 'owner: cannot read the Google sign-in');

-- Deleting a company keeps its people
update contacts set company_id = (select id from companies limit 1);
delete from companies;
select is((select count(*)::int from contacts where company_id is null), 1, 'deleting a company keeps its people');

select * from finish();
rollback;
