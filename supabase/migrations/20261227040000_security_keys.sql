-- The second step: a security key, checked by our own function `crm-key`, because a hosted Supabase refuses keys as its own second step.
-- Password first. Then the key signs a one-time challenge made for exactly that session, and the database marks the session.
-- A password alone reads and changes no records, ever: until two keys and an emergency key are set up, it opens only that setup.
alter table crm.owners add column keys_on_at timestamptz;
comment on column crm.owners.keys_on_at is 'When the key setup was finished. Before that, nobody gets in as this owner.';

create table crm.keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references crm.owners(user_id) on delete cascade,
  credential_id text not null unique,
  public_key text not null,
  counter bigint not null default 0,
  name text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
create index on crm.keys (user_id);
create table crm.key_challenges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references crm.owners(user_id) on delete cascade,
  session_id uuid not null,
  kind text not null check (kind in ('add', 'use')),
  challenge text not null,
  expires_at timestamptz not null default now() + interval '2 minutes',
  unique (session_id, kind)
);
-- Sessions that showed a key, or used the emergency key (key_id is null). Removing a key locks what it opened.
create table crm.key_sessions (
  session_id uuid primary key,
  user_id uuid not null references crm.owners(user_id) on delete cascade,
  key_id uuid references crm.keys(id) on delete cascade,
  at timestamptz not null default now()
);
create index on crm.key_sessions (key_id);
create table crm.emergency_keys (
  user_id uuid primary key references crm.owners(user_id) on delete cascade,
  salt text not null, hash text not null,
  created_at timestamptz not null default now(),
  tested_at timestamptz, used_at timestamptz,
  wrong int not null default 0, locked_until timestamptz
);
create table crm.security_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references crm.owners(user_id) on delete cascade,
  at timestamptz not null default now(),
  what text not null
);
create index on crm.security_log (user_id, id);
-- the domain the keys belong to, and the full address of the app: typed in at setup, so never in the code
insert into crm.settings values ('key_site', '{}');

do $$ declare t text; begin
  foreach t in array array['keys', 'key_challenges', 'key_sessions', 'emergency_keys', 'security_log'] loop
    execute format('alter table crm.%I enable row level security', t);
    execute format('alter table crm.%I force row level security', t);
    execute format('create policy ours on crm.%I to crm_migrator using (true) with check (true)', t);
    execute format('revoke all on crm.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;

create function crm.session_id() returns uuid language sql stable set search_path = '' as $$ select nullif(crm.jwt() ->> 'session_id', '')::uuid $$;
create function crm.key_shown(p_user uuid, p_session uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from crm.key_sessions where session_id = p_session and user_id = p_user) $$;

-- The password was right and this is a person: enough for the key screens, never for records.
create function crm.password_ok() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from crm.owners where user_id = crm.uid()) and crm.jwt() ->> 'client_id' is null $$;

create or replace function crm.is_owner() returns boolean language sql stable security definer set search_path = '' as $$
  select crm.password_ok() and (crm.setting('require_second_step') <> 'true'::jsonb
    or (exists (select 1 from crm.owners where user_id = crm.uid() and keys_on_at is not null) and crm.key_shown(crm.uid(), crm.session_id()))) $$;

create or replace function crm_api.whoami() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('owner', crm.is_owner(), 'needs_second_step', crm.password_ok() and not crm.is_owner(),
    'setup', crm.password_ok() and not crm.is_owner() and exists (select 1 from crm.owners where user_id = crm.uid() and keys_on_at is null)) $$;

-- Keys may be changed while the setup is not finished, and after that only by a session that showed a key.
create function crm.may_change_keys(p_user uuid, p_session uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from crm.owners where user_id = p_user and (keys_on_at is null or crm.key_shown(p_user, p_session))) $$;

create function crm.note_security(p_user uuid, p_what text) returns void language sql set search_path = '' as $$ insert into crm.security_log (user_id, what) values (p_user, p_what) $$;

-- 'right', 'wrong', 'locked' or 'none'. An answer, not an error, so that a wrong try is remembered.
create function crm.try_emergency(p_user uuid, p_key text) returns text language plpgsql set search_path = '' as $$
declare e crm.emergency_keys;
begin
  select * into e from crm.emergency_keys where user_id = p_user for update;
  if e.user_id is null or e.used_at is not null then return 'none'; end if;
  if e.locked_until > now() then return 'locked'; end if;
  if e.hash = encode(sha256(convert_to(e.salt || lower(regexp_replace(coalesce(p_key, ''), '[^0-9a-zA-Z]', '', 'g')), 'utf8')), 'hex') then
    update crm.emergency_keys set wrong = 0, locked_until = null where user_id = p_user;
    return 'right';
  end if;
  update crm.emergency_keys set wrong = case when e.wrong >= 4 then 0 else e.wrong + 1 end,
    locked_until = case when e.wrong >= 4 then now() + interval '1 hour' end where user_id = p_user;
  perform crm.note_security(p_user, case when e.wrong >= 4 then 'Emergency key locked for an hour after five wrong tries' else 'Wrong emergency key' end);
  return case when e.wrong >= 4 then 'locked' else 'wrong' end;
end $$;

-- ================================================================ for the app, after the password
create function crm_api.keys(action text, args jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := crm.uid(); here uuid := crm.session_id(); done_at timestamptz; may boolean; site jsonb := crm.setting('key_site'); k crm.keys; e crm.emergency_keys; t text; rp text; origin text;
begin
  if not crm.password_ok() or here is null then raise exception 'not_owner' using errcode = '42501'; end if;
  select keys_on_at into done_at from crm.owners where user_id = me for update;
  may := crm.may_change_keys(me, here);

  -- what a session with only the password may do once the setup is finished: ask how it stands, use the emergency key, sign out
  case action
  when 'state' then
    select * into e from crm.emergency_keys where user_id = me;
    t := jsonb_build_object('on', done_at is not null, 'shown', crm.key_shown(me, here))::text;
    if not may then return t::jsonb; end if;
    return t::jsonb || jsonb_build_object('site', site,
      'emergency', jsonb_build_object('exists', e.user_id is not null and e.used_at is null, 'tested', e.used_at is null and e.tested_at is not null, 'created_at', e.created_at),
      'keys', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'credential_id', credential_id, 'name', name, 'created_at', created_at, 'last_used_at', last_used_at) order by created_at, id), '[]') from crm.keys where user_id = me),
      'log', (select coalesce(jsonb_agg(jsonb_build_object('at', at, 'what', what) order by id desc), '[]') from (select * from crm.security_log where user_id = me order by id desc limit 20) l));
  when 'forget' then delete from crm.key_sessions where session_id = here and user_id = me; return '{"ok":true}';
  when 'use_emergency' then
    if done_at is null then raise exception 'not_ready: finish the setup first'; end if;
    t := crm.try_emergency(me, args ->> 'key');
    if t = 'right' then
      update crm.emergency_keys set used_at = now() where user_id = me;
      insert into crm.key_sessions (session_id, user_id) values (here, me) on conflict (session_id) do nothing;
      perform crm.note_security(me, 'Signed in with the emergency key, which is now used up');
    end if;
    return jsonb_build_object('result', t);
  else end case;

  if not may then raise exception 'key_first: use a security key first' using errcode = '42501'; end if;
  case action
  when 'site' then
    rp := lower(btrim(args ->> 'domain')); origin := lower(rtrim(btrim(args ->> 'address'), '/'));
    if coalesce(rp, '') !~ '^[a-z0-9]([a-z0-9.-]{0,250}[a-z0-9])?$' then raise exception 'bad_value: type the key domain without https://, like example.com'; end if;
    if coalesce(origin, '') !~ '^(https://[a-z0-9][a-z0-9.-]*(:\d{1,5})?|http://localhost(:\d{1,5})?)$' then raise exception 'bad_value: type the full address, like https://crm.example.com'; end if;
    t := substring(origin from '^https?://([^:]+)');
    if t <> rp and right(t, length(rp) + 1) <> '.' || rp then raise exception 'bad_value: the address must be on the key domain, or a part of it'; end if;
    if exists (select 1 from crm.keys) and site ->> 'domain' is distinct from rp then raise exception 'has_keys: your keys only work for %. To change the key domain, remove them first.', site ->> 'domain'; end if;
    update crm.settings set value = jsonb_build_object('domain', rp, 'address', origin) where key = 'key_site';
    perform crm.note_security(me, format('Key address set to %s', origin));
  when 'remove' then
    select * into k from crm.keys where id = (args ->> 'id')::uuid and user_id = me;
    if k.id is null then raise exception 'not_found: there is no such key'; end if;
    if done_at is not null and (select count(*) from crm.keys where user_id = me) < 2 then raise exception 'last_key: this is your last key. Add another one first.'; end if;
    delete from crm.keys where id = k.id;
    perform crm.note_security(me, format('Key removed: %s', k.name));
  when 'make_emergency' then
    -- 160 random bits, shown once; only a salted hash is kept
    t := left(encode(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'hex'), 40);
    delete from crm.emergency_keys where user_id = me;
    insert into crm.emergency_keys (user_id, salt, hash) select me, s, encode(sha256(convert_to(s || t, 'utf8')), 'hex') from (select gen_random_uuid()::text s) x;
    perform crm.note_security(me, 'New emergency key made');
    return jsonb_build_object('key', t);
  when 'test_emergency' then
    t := crm.try_emergency(me, args ->> 'key');
    if t = 'right' then update crm.emergency_keys set tested_at = now() where user_id = me; end if;
    return jsonb_build_object('result', t);
  when 'finish' then
    if done_at is not null then return '{"ok":true}'; end if;
    if (select count(*) from crm.keys where user_id = me) < 2 then raise exception 'two_keys: add two security keys first'; end if;
    if exists (select 1 from crm.keys where user_id = me and last_used_at is null) then raise exception 'untested: test every key first'; end if;
    -- the owner names each key, so one that someone else slipped in with the password stands out
    if (select array_agg(id::text order by id::text) from crm.keys where user_id = me) is distinct from (select array_agg(distinct x order by x) from jsonb_array_elements_text(coalesce(args -> 'keys', '[]')) x) then
      raise exception 'confirm_keys: tick every key that is yours, and remove any other'; end if;
    if not exists (select 1 from crm.emergency_keys where user_id = me and tested_at is not null and used_at is null) then raise exception 'emergency: make an emergency key and test it first'; end if;
    if not crm.key_shown(me, here) then raise exception 'key_first: test one of your keys now, then finish'; end if;
    update crm.owners set keys_on_at = now() where user_id = me;
    perform crm.note_security(me, 'Setup finished: password and security key required');
  else raise exception 'unknown_action: %', action;
  end case;
  return '{"ok":true}';
end $$;

-- ================================================================ for the function crm-key only
-- It has already asked Supabase whose session this is, and it checks the signature itself.
create function crm_api.key_check(action text, p_user uuid, p_session uuid, args jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare k crm.keys; c crm.key_challenges; ch text; site jsonb := crm.setting('key_site');
begin
  perform 1 from crm.owners where user_id = p_user;
  if not found or p_session is null then raise exception 'not_owner' using errcode = '42501'; end if;
  case action
  when 'begin' then
    if site ->> 'domain' is null then raise exception 'no_site: save the address the keys belong to first'; end if;
    if args ->> 'kind' = 'add' and not crm.may_change_keys(p_user, p_session) then raise exception 'key_first: use a security key first'; end if;
    if args ->> 'kind' = 'use' and not exists (select 1 from crm.keys where user_id = p_user) then raise exception 'no_keys: there is no security key yet'; end if;
    delete from crm.key_challenges where expires_at < now();
    ch := translate(rtrim(encode(sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid())), 'base64'), '='), '+/', '-_');
    insert into crm.key_challenges (user_id, session_id, kind, challenge) values (p_user, p_session, args ->> 'kind', ch)
      on conflict (session_id, kind) do update set id = gen_random_uuid(), user_id = excluded.user_id, challenge = excluded.challenge, expires_at = excluded.expires_at returning * into c;
    return jsonb_build_object('id', c.id, 'challenge', ch, 'site', site, 'keys', (select coalesce(jsonb_agg(credential_id), '[]') from crm.keys where user_id = p_user));
  -- one use, two minutes, the same person, the same session, the same purpose
  when 'take' then
    delete from crm.key_challenges where id = (args ->> 'id')::uuid and user_id = p_user and session_id = p_session and kind = args ->> 'kind' and expires_at > now() returning * into c;
    if c.id is null then raise exception 'too_late: that took too long or was used already. Try again.'; end if;
    select * into k from crm.keys where user_id = p_user and credential_id = args ->> 'credential_id';
    return jsonb_build_object('challenge', c.challenge, 'site', site, 'key', case when k.id is not null then jsonb_build_object('id', k.id, 'public_key', k.public_key, 'counter', k.counter) end);
  when 'add' then
    if not crm.may_change_keys(p_user, p_session) then raise exception 'key_first: use a security key first'; end if;
    if (select count(*) from crm.keys where user_id = p_user) >= 10 then raise exception 'too_many: remove a key first'; end if;
    insert into crm.keys (user_id, credential_id, public_key, counter, name)
      values (p_user, args ->> 'credential_id', args ->> 'public_key', (args ->> 'counter')::bigint, left(coalesce(nullif(btrim(args ->> 'name'), ''), 'Security key'), 40)) returning * into k;
    perform crm.note_security(p_user, format('Key added: %s', k.name));
  when 'shown' then
    -- a counter that did not go up means a copied key; keys that do not count always say 0
    update crm.keys set counter = (args ->> 'counter')::bigint, last_used_at = now()
      where id = (args ->> 'key_id')::uuid and user_id = p_user and (counter < (args ->> 'counter')::bigint or (counter = 0 and (args ->> 'counter')::bigint = 0)) returning * into k;
    if k.id is null then raise exception 'copied_key: that key looks like a copy, so it was refused'; end if;
    insert into crm.key_sessions (session_id, user_id, key_id) values (p_session, p_user, k.id)
      on conflict (session_id) do update set key_id = excluded.key_id, at = now() where crm.key_sessions.user_id = excluded.user_id;
  else raise exception 'unknown_action: %', action;
  end case;
  return '{"ok":true}';
end $$;

revoke all on all functions in schema crm from public;
revoke all on function crm_api.keys(text, jsonb), crm_api.key_check(text, uuid, uuid, jsonb) from public;
grant execute on function crm_api.keys(text, jsonb) to authenticated;
grant usage on schema crm_api to service_role;
grant execute on function crm_api.key_check(text, uuid, uuid, jsonb) to service_role;
