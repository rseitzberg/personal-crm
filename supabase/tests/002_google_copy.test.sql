-- The one-way copy from Google Contacts. Made-up data only.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select * from no_plan();

insert into user_invitations values ('00000000-0000-4000-8000-000000000001');
insert into auth.users (id, email) values ('00000000-0000-4000-8000-000000000001', 'owner@example.test');

create function pg_temp.person(id text, etag text, extra jsonb) returns jsonb language sql as $$
  select jsonb_build_object('resourceName', 'people/' || id, 'etag', etag) || extra
$$;
-- One copy with one page of people, as the server does it
create function pg_temp.copy(people jsonb, force_full boolean default false) returns jsonb language plpgsql as $$
declare r bigint;
begin
  select run_id into r from google_sync_begin((select id from google_accounts), force_full);
  perform google_sync_people(r, people);
  return google_sync_finish(r, 'token-' || r);
end $$;
create function pg_temp.contact(google_id text) returns contacts language sql as $$
  select c.* from contacts c join google_contacts g on g.contact_id = c.id where g.resource_name = 'people/' || google_id
$$;

-- Connecting
select google_save_connection((select id from sales), 'made-up-refresh-token');
select is(google_refresh_token((select id from google_accounts)), 'made-up-refresh-token', 'the sign-in is stored');
select is_empty($$ select 1 from vault.secrets where secret like '%made-up%' $$, 'and stored encrypted');
select google_oauth_begin((select id from sales), 'state-1', 'verifier-1');
select results_eq($$ select code_verifier from google_oauth_consume('state-1') $$, array['verifier-1'], 'a sign-in state works');
select is_empty($$ select 1 from google_oauth_consume('state-1') $$, 'but only once');

-- First copy
select is(pg_temp.copy(jsonb_build_array(
  pg_temp.person('ada', 'e1', '{
    "names": [
      {"givenName": "A. from her own profile", "metadata": {"primary": true, "source": {"type": "PROFILE"}}},
      {"givenName": "Ada", "familyName": "Sample", "metadata": {"source": {"type": "CONTACT"}}}],
    "organizations": [{"name": "Sample Heating Co", "title": "Engineer"}],
    "emailAddresses": [{"value": "Ada@Example.test", "type": "work"}, {"value": "ada@example.test", "type": "home"}, {"value": "ada@home.test", "type": "home"}],
    "phoneNumbers": [{"value": "(555) 010-0100", "canonicalForm": "+15550100100", "type": "mobile"}],
    "biographies": [{"value": "Met at a trade fair"}],
    "urls": [{"value": "https://evil.example/?linkedin.com/in/x"}, {"value": "https://www.linkedin.com/in/ada-sample"}],
    "photos": [{"url": "https://photos.example/default.jpg", "default": true}],
    "birthdays": [{"date": {"year": 1990, "month": 2, "day": 3}}],
    "relations": [{"person": "Bo Sample", "type": "spouse"}],
    "userDefined": [{"key": "Boat", "value": "Blue"}]}'),
  pg_temp.person('noname', 'e1', '{"emailAddresses": [{"value": "info@shop.test"}], "organizations": [{"name": "sample heating co"}]}'),
  pg_temp.person('empty', 'e1', '{}')
)), '{"full": true, "created": 3, "updated": 0, "unchanged": 0, "deleted_in_google": 0}', 'first copy adds everyone');

select is(first_name || ' ' || last_name, 'Ada Sample', 'the name typed into Contacts wins over the profile') from pg_temp.contact('ada');
select is(email_jsonb, '[{"email": "ada@example.test", "type": "Work"}, {"email": "ada@home.test", "type": "Home"}]', 'emails, without repeats') from pg_temp.contact('ada');
select is(phone_jsonb, '[{"number": "+15550100100", "type": "Other"}]', 'phone in international form') from pg_temp.contact('ada');
select is(title || '|' || background || '|' || linkedin_url, 'Engineer|Met at a trade fair|https://www.linkedin.com/in/ada-sample', 'title, notes and LinkedIn') from pg_temp.contact('ada');
select is(avatar, null, 'Google''s placeholder photo is skipped') from pg_temp.contact('ada');
select is(person #>> '{userDefined,0,value}', 'Blue', 'fields the CRM has no place for are kept') from google_contacts where resource_name = 'people/ada';
select is(first_name, 'sample heating co', 'a contact without a name shows its company') from pg_temp.contact('noname');
select is(first_name, '(no name)', 'an empty contact still gets a label') from pg_temp.contact('empty');
select is((select count(*)::int from companies), 1, 'the same company, whatever its capitals, is added once');

-- Changes in Google, with and without edits in the CRM
update contacts set title = 'Chief engineer (edited here)' where id = (pg_temp.contact('ada')).id;
select is(pg_temp.copy(jsonb_build_array(pg_temp.person('ada', 'e2', '{
    "names": [{"givenName": "Ada", "familyName": "Sample-Jones"}],
    "organizations": [{"name": "Sample Heating Co", "title": "Lead engineer"}],
    "phoneNumbers": [{"value": "555 0199"}]}'))),
  '{"full": false, "created": 0, "updated": 1, "unchanged": 0, "deleted_in_google": 0}', 'a later copy only has changes');
select is(last_name, 'Sample-Jones', 'a field changed in Google follows') from pg_temp.contact('ada');
select is(email_jsonb, null, 'a field emptied in Google empties') from pg_temp.contact('ada');
select is(title, 'Chief engineer (edited here)', 'a field edited in the CRM stays') from pg_temp.contact('ada');
select is(kept_fields, array['title'], 'and is listed') from google_contacts where resource_name = 'people/ada';
select is(pg_temp.copy(jsonb_build_array(pg_temp.person('ada', 'e3', '{
    "names": [{"givenName": "Ada", "familyName": "Sample-Jones"}],
    "organizations": [{"name": "Sample Heating Co", "title": "Lead engineer"}],
    "phoneNumbers": [{"value": "555 0199"}], "nicknames": [{"value": "Addie"}]}'))) ->> 'updated', '1', 'another change in Google');
select is(title, 'Chief engineer (edited here)', 'the CRM edit still stays') from pg_temp.contact('ada');

-- Merged in Google: the old resource name leads to the same contact
select is(pg_temp.copy(jsonb_build_array(pg_temp.person('ada-new', 'e4', '{
    "metadata": {"previousResourceNames": ["people/ada"]}, "names": [{"givenName": "Ada", "familyName": "Sample-Jones"}]}'))) ->> 'created', '0', 'a renamed Google contact is not added twice');
select is((select count(*)::int from google_contacts where resource_name = 'people/ada-new'), 1, 'its link follows');

-- Deleted in Google
select is(pg_temp.copy('[{"resourceName": "people/empty", "metadata": {"deleted": true}}]') ->> 'deleted_in_google', '1', 'a deletion in Google is noticed');
select is(first_name, '(no name)', 'but the CRM contact stays') from pg_temp.contact('empty');
select is(pg_temp.copy(jsonb_build_array(pg_temp.person('noname', 'e1', '{}')), true) ->> 'deleted_in_google', '1', 'a full copy notices who is missing');
select is((select count(*)::int from contacts), 3, 'and still deletes nobody');

-- Deleted in the CRM
delete from contacts where id = (pg_temp.contact('noname')).id;
select is(pg_temp.copy(jsonb_build_array(pg_temp.person('noname', 'e9', '{"names": [{"givenName": "Back"}]}'))) ->> 'created', '0', 'a contact deleted in the CRM does not come back');
select is((select count(*)::int from contacts), 2, 'and stays deleted');

-- A full copy that suddenly misses many people is refused
select pg_temp.copy((select jsonb_agg(pg_temp.person('n' || i, 'e1', '{}')) from generate_series(1, 10) i), false);
select throws_like($$ select pg_temp.copy('[]', true) $$, '%Nothing was marked as deleted%', 'an empty answer from Google does not mark everyone deleted');

-- Two copies at once, and failures
select isnt_empty($$ select * from google_sync_begin((select id from google_accounts)) $$, 'a copy starts');
select is_empty($$ select * from google_sync_begin((select id from google_accounts)) $$, 'a second one waits');
select google_sync_fail((select max(id) from google_sync_runs), 'sign-in revoked', 'reconnect');
select is(status, 'needs_reconnect', 'a revoked sign-in is shown') from google_accounts;
select is_empty($$ select 1 from google_sync_runs where finished_at is null $$, 'a failed copy is closed');

-- Merging in the CRM
select set_config('test.winner', (pg_temp.contact('n1')).id::text, true), set_config('test.loser', (pg_temp.contact('n2')).id::text, true), set_config('test.last', (pg_temp.contact('n3')).id::text, true);
set local role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-000000000001", "role": "authenticated"}', true);
select merge_contacts(current_setting('test.loser')::bigint, current_setting('test.winner')::bigint);
select is((select contact_id from google_contacts where resource_name = 'people/n2'), current_setting('test.winner')::bigint, 'the Google link moves to the contact that stays');
select merge_contacts(current_setting('test.winner')::bigint, current_setting('test.last')::bigint);
select is(resolve_contact_id(current_setting('test.loser')::bigint), current_setting('test.last')::bigint, 'an old id leads to the current contact, through two merges');
select throws_ok(format('select merge_contacts(%1$s, %1$s)', current_setting('test.last')), 'P0001', 'A contact cannot be merged into itself', 'merging a contact into itself is refused');
reset role;

-- Disconnecting
select google_disconnect((select id from google_accounts));
select is_empty($$ select 1 from vault.secrets where name like 'google_refresh_token_%' $$, 'disconnecting forgets the sign-in');
select ok((select count(*) from contacts) > 0, 'and keeps the contacts');

select * from finish();
rollback;
