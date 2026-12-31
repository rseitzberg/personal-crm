-- Details go out of date. Each person and company keeps when theirs were last confirmed, and there is one list of
-- the ones to look at: not confirmed for a while, or with no way to reach them.
-- As before, what earlier files made is wrapped, not edited: x_3 is the version before this file.

alter table crm.contacts add column confirmed_at timestamptz;
alter table crm.companies add column confirmed_at timestamptz;
insert into crm.settings (key, value) values ('check_days', '365');

create function crm.check_days() returns int language sql stable set search_path = '' as $$ select coalesce((crm.setting('check_days') #>> '{}')::int, 365) $$;

-- A person is reached by email or phone, a company by phone or website.
create function crm.reachable(obj text, r jsonb) returns boolean language sql immutable set search_path = '' as $$
  select case obj when 'contact' then coalesce(nullif(r ->> 'email', ''), nullif(r ->> 'phone', '')) is not null
      or jsonb_array_length(coalesce(r -> 'more_emails', '[]')) > 0 or jsonb_array_length(coalesce(r -> 'more_phones', '[]')) > 0
    else coalesce(nullif(r ->> 'phone', ''), nullif(r ->> 'domain', ''), nullif(r ->> 'website', '')) is not null end $$;

-- Writing down a new way to reach someone confirms their details. Taking the last one away puts them on the list.
create function crm.details_confirmed() returns trigger language plpgsql set search_path = '' as $$
declare obj text := tg_argv[0]; o jsonb := to_jsonb(old); n jsonb := to_jsonb(new);
  keys text[] := case tg_argv[0] when 'contact' then array['email', 'phone', 'more_emails', 'more_phones', 'address'] else array['phone', 'domain', 'website', 'address'] end;
begin
  -- an undo puts back what was there, this column included
  if coalesce(current_setting('crm.undoing', true), '') = 'on' or new.confirmed_at is distinct from old.confirmed_at
     or not exists (select 1 from unnest(keys) k where o -> k is distinct from n -> k) then return new; end if;
  if crm.reachable(obj, n) then new.confirmed_at := now();
  elsif crm.reachable(obj, o) then new.confirmed_at := null;
  end if;
  return new;
end $$;
create trigger a_confirmed before update on crm.contacts for each row execute function crm.details_confirmed('contact');
create trigger a_confirmed before update on crm.companies for each row execute function crm.details_confirmed('company');

-- "Still right". "at" says when it was checked, if not just now; a confirmation never moves back.
create function crm.confirm_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare obj text := op ->> 'object'; i uuid; seen timestamptz; n int;
begin
  if obj is null or obj not in ('contact', 'company') then raise exception 'bad_value: only a contact or a company can be confirmed'; end if;
  i := crm.live_id(obj, crm.ref(refs, op ->> 'id'));
  begin seen := coalesce((op ->> 'at')::timestamptz, now()); exception when others then raise exception 'bad_value: "at" is not a time'; end;
  if seen > now() + interval '5 minutes' then raise exception 'bad_value: "at" cannot be in the future'; end if;
  execute format('update crm.%I set confirmed_at = greatest(confirmed_at, $1) where id = $2 and archived_at is null', crm.tbl(obj)) using least(seen, now()), i;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'not_found: that % is archived', obj; end if;
  return jsonb_build_object('object', obj, 'id', i);
end $$;

alter function crm.op_class(jsonb) rename to op_class_3;
create function crm.op_class(op jsonb) returns text language sql immutable set search_path = '' as $$
  select case when op ->> 'op' = 'confirm' then 'details' else crm.op_class_3(op) end $$;

alter function crm.run_op(jsonb, jsonb) rename to run_op_3;
create function crm.run_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare r jsonb; keep uuid; was timestamptz; t text;
begin
  if op ->> 'op' = 'confirm' then return crm.confirm_op(op, refs); end if;
  if op ->> 'op' = 'merge' and op ->> 'object' in ('contact', 'company') then
    keep := crm.live_id(op ->> 'object', op ->> 'keep'); t := crm.tbl(op ->> 'object');
    execute format('select confirmed_at from crm.%I where id = $1', t) into was using keep;
  end if;
  r := crm.run_op_3(op, refs);
  -- filling gaps from a duplicate is not the same as checking them
  if keep is not null then execute format('update crm.%I set confirmed_at = $1 where id = $2 and confirmed_at is distinct from $1', t) using was, keep; end if;
  return r;
end $$;

-- ---------------------------------------------------------------- the list
create function crm.to_check(days int) returns table (object text, id uuid, why text, confirmed_at timestamptz, since timestamptz, r jsonb)
language sql stable set search_path = '' as $$
  select x.o, x.id, case when x.confirmed_at is null and not crm.reachable(x.o, x.j) then 'unreachable' else 'old' end, x.confirmed_at, coalesce(x.confirmed_at, x.created_at), x.j
  from (select 'contact' o, c.id, to_jsonb(c) j, c.confirmed_at, c.created_at from crm.contacts c where c.archived_at is null
    union all select 'company', c.id, to_jsonb(c), c.confirmed_at, c.created_at from crm.companies c where c.archived_at is null) x
  where (x.confirmed_at is null and not crm.reachable(x.o, x.j)) or coalesce(x.confirmed_at, x.created_at) < now() - make_interval(days => days) $$;

create function crm.r_check(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  with d as (select c.*, crm.title_of(c.object, c.id) title from crm.to_check(crm.check_days()) c where p ->> 'object' is null or c.object = p ->> 'object'),
  n as (select d.*, row_number() over (order by d.why <> 'unreachable', d.since, lower(d.title), d.id) k from d),
  s as (select * from n order by k limit least(greatest(coalesce((p ->> 'limit')::int, 50), 1), 200) offset greatest(coalesce((p ->> 'offset')::int, 0), 0))
  select jsonb_build_object('days', crm.check_days(), 'total', (select count(*) from d), 'offset', greatest(coalesce((p ->> 'offset')::int, 0), 0),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('object', object, 'id', id, 'title', title, 'why', why, 'confirmed_at', confirmed_at, 'since', since,
      'email', r ->> 'email', 'phone', r ->> 'phone', 'website', r ->> 'website') order by k) from s), '[]')) $$;

alter function crm.r_dashboard(jsonb) rename to r_dashboard_3;
create function crm.r_dashboard(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select crm.r_dashboard_3(p) || jsonb_build_object('check_total', (select count(*) from crm.to_check(crm.check_days()))) $$;

alter function crm.r_schema(jsonb) rename to r_schema_3;
create function crm.r_schema(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select crm.r_schema_3(p) || jsonb_build_object('check_days', crm.check_days()) $$;

-- The new read, the new setting, and an undo that a later confirmation does not stand in the way of.
-- Each line is put into the function that needs it. It stops if any of them is not where it should be.
do $do$
declare x record; def text;
begin
  for x in select * from (values
    ('crm.read(text,jsonb)', $a$else raise exception 'unknown_action: %', action;$a$, $b$when 'check' then return crm.r_check(p);
    else raise exception 'unknown_action: %', action;$b$),
    ('crm_api.manage(text,jsonb)', $a$else raise exception 'unknown_setting: %', k;$a$, $b$when 'check_days' then if jsonb_typeof(j) <> 'number' or (j #>> '{}')::numeric not between 1 and 3650 or (j #>> '{}')::numeric % 1 <> 0 then raise exception 'bad_value: use a whole number of days from 1 to 3650'; end if;
      else raise exception 'unknown_setting: %', k;$b$),
    ('crm.undo(uuid,text)', $a$set_config('crm.quiet_links', 'on', true);$a$, $b$set_config('crm.quiet_links', 'on', true), set_config('crm.undoing', 'on', true);$b$),
    ('crm.undo(uuid,text)', $a$set_config('crm.import_id', '', true);$a$, $b$set_config('crm.import_id', '', true), set_config('crm.undoing', '', true);$b$),
    ('crm.undo(uuid,text)', $a$'closed_at', 'completed_at', 'custom') loop$a$, $b$'closed_at', 'completed_at', 'custom', 'confirmed_at') loop$b$),
    ('crm.undo(uuid,text)', $a$if r.tbl = 'tasks' and r.after -> 'status' <> r.before -> 'status' then$a$, $b$-- a later confirmation stands
      if r.after -> 'confirmed_at' is distinct from r.before -> 'confirmed_at' and cur -> 'confirmed_at' is not distinct from r.after -> 'confirmed_at' then
        back := back || jsonb_build_object('confirmed_at', r.before -> 'confirmed_at');
      end if;
      if r.tbl = 'tasks' and r.after -> 'status' <> r.before -> 'status' then$b$)) v(fn, old, new)
  loop
    def := pg_get_functiondef(x.fn::regprocedure);
    if position(x.old in def) = 0 then raise exception '% does not hold: %', x.fn, x.old; end if;
    execute replace(def, x.old, x.new);
  end loop;
end $do$;

revoke all on all functions in schema crm from public;
