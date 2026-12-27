-- The personal side: how often to be in touch, birthdays, and how people are related.
-- Earlier files may already be in a database, so what they made is wrapped here, not edited: x_1 is the version before this file.

alter table crm.contacts add column keep_in_touch_days int check (keep_in_touch_days between 1 and 3650);
insert into crm.fields (object, key, label, type, position, options, standard, read_only) values
  ('contact','keep_in_touch_days','Keep in touch every (days)','number',12,'[]',true,false);

-- "other_id is contact_id's <what>", and the other way round "contact_id is other_id's <back>".
create table crm.relations (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references crm.contacts(id),
  other_id uuid not null references crm.contacts(id),
  what text not null check (length(what) between 1 and 60),
  back text check (length(back) between 1 and 60),
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  check (contact_id <> other_id)
);
create unique index relations_once on crm.relations (least(contact_id, other_id), greatest(contact_id, other_id)) where archived_at is null;
create index on crm.relations (contact_id);
create index on crm.relations (other_id);
alter table crm.relations enable row level security;
alter table crm.relations force row level security;
create policy ours on crm.relations to crm_migrator using (true) with check (true);
revoke all on crm.relations from public, anon, authenticated;
create trigger a_log after insert or update or delete on crm.relations for each row execute function crm.log_row();

-- ---------------------------------------------------------------- relate and unrelate
create function crm.relation_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare a uuid := crm.live_id('contact', crm.ref(refs, op ->> 'contact')); b uuid := crm.live_id('contact', crm.ref(refs, op ->> 'other')); r crm.relations; w text; k text; ends jsonb;
  backs jsonb := '{"spouse":"Spouse","husband":"Spouse","wife":"Spouse","partner":"Partner","friend":"Friend","sibling":"Sibling","brother":"Sibling","sister":"Sibling","cousin":"Cousin","colleague":"Colleague","neighbor":"Neighbor","neighbour":"Neighbour","roommate":"Roommate","parent":"Child","mother":"Child","father":"Child","child":"Parent","son":"Parent","daughter":"Parent","grandparent":"Grandchild","grandmother":"Grandchild","grandfather":"Grandchild","grandchild":"Grandparent","manager":"Team member","boss":"Team member"}';
begin
  if a = b then raise exception 'bad_link: pick two different people'; end if;
  select * into r from crm.relations x where x.archived_at is null and least(x.contact_id, x.other_id) = least(a, b) and greatest(x.contact_id, x.other_id) = greatest(a, b);
  ends := jsonb_build_array(jsonb_build_object('object', 'contact', 'id', a, 'title', crm.title_of('contact', a)), jsonb_build_object('object', 'contact', 'id', b, 'title', crm.title_of('contact', b)));
  if op ->> 'op' = 'unrelate' then
    if r.id is null then raise exception 'not_found: those two are not related here'; end if;
    update crm.relations set archived_at = now() where id = r.id;
    perform crm.add_activity('unlinked', null, null, jsonb_build_object('ends', ends), ends);
    return jsonb_build_object('relation', r.id);
  end if;
  w := btrim(op ->> 'what'); k := btrim(op ->> 'back');
  if coalesce(w, '') = '' or length(w) > 60 or length(k) > 60 then raise exception 'bad_value: say in "what" who the other person is to them, such as "Sister"'; end if;
  k := coalesce(nullif(k, ''), backs ->> lower(w));
  if r.id is null then
    insert into crm.relations (contact_id, other_id, what, back, created_by) values (a, b, w, k, crm.actor()) returning * into r;
    perform crm.add_activity('linked', null, null, jsonb_build_object('ends', ends, 'what', w), ends);
  else
    update crm.relations set contact_id = a, other_id = b, what = w, back = k where id = r.id;
  end if;
  return jsonb_build_object('relation', r.id);
end $$;

alter function crm.op_class(jsonb) rename to op_class_1;
create function crm.op_class(op jsonb) returns text language sql immutable set search_path = '' as $$
  select case when op ->> 'op' in ('relate', 'unrelate') then 'links' else crm.op_class_1(op) end $$;

-- Whoever the merged-away contact was related to is now related to the one that stays.
create function crm.merge_relations(keep uuid, lose uuid) returns void language plpgsql set search_path = '' as $$
declare r crm.relations; other uuid;
begin
  for r in select * from crm.relations x where x.archived_at is null and lose in (x.contact_id, x.other_id) loop
    other := case when r.contact_id = lose then r.other_id else r.contact_id end;
    if other = keep or exists (select 1 from crm.relations x where x.archived_at is null and least(x.contact_id, x.other_id) = least(keep, other) and greatest(x.contact_id, x.other_id) = greatest(keep, other)) then
      update crm.relations set archived_at = now() where id = r.id;
    else
      update crm.relations set contact_id = case when contact_id = lose then keep else contact_id end, other_id = case when other_id = lose then keep else other_id end where id = r.id;
    end if;
  end loop;
end $$;

alter function crm.run_op(jsonb, jsonb) rename to run_op_1;
create function crm.run_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare r jsonb; keep uuid; lose uuid;
begin
  if op ->> 'op' in ('relate', 'unrelate') then return crm.relation_op(op, refs); end if;
  if op ->> 'op' = 'merge' and op ->> 'object' = 'contact' then keep := crm.live_id('contact', op ->> 'keep'); lose := crm.live_id('contact', op ->> 'lose'); end if;
  r := crm.run_op_1(op, refs);
  if lose is not null then perform crm.merge_relations(keep, lose); end if;
  return r;
end $$;

-- ---------------------------------------------------------------- reading
create function crm.relations_of(p uuid) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', o, 'title', crm.title_of('contact', o), 'is', w) order by lower(crm.title_of('contact', o)), o), '[]') from (
    select x.other_id o, x.what w from crm.relations x where x.contact_id = p and x.archived_at is null
    union all select x.contact_id, coalesce(x.back, x.what || ' of') from crm.relations x where x.other_id = p and x.archived_at is null) z
  where (select c.archived_at is null from crm.contacts c where c.id = o) $$;

alter function crm.r_record(jsonb) rename to r_record_1;
create function crm.r_record(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare r jsonb := crm.r_record_1(p);
begin
  if p ->> 'object' = 'contact' then r := r || jsonb_build_object('relations', crm.relations_of((r -> 'record' ->> 'id')::uuid)); end if;
  return r;
end $$;

-- When someone was last called, written to or met. A note alone does not count.
create function crm.last_touch(p uuid) returns timestamptz language sql stable set search_path = '' as $$
  select max(a.at) from crm.activity_links l join crm.activities a on a.id = l.activity_id
  where l.object = 'contact' and l.object_id = p and a.retracted_at is null
    and (a.kind in ('call', 'email', 'meeting') or (a.kind = 'task_completed' and a.data ->> 'task_type' in ('call', 'email', 'meeting'))) $$;

create function crm.r_touch(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  with b as (select c.id, c.phone, c.birthday, extract(year from crm.today())::int - extract(year from c.birthday)::int n from crm.contacts c where c.archived_at is null and c.birthday is not null),
  -- a birthday on February 29 is kept on the 28th in other years
  d as (select id, phone, n + case when (birthday + make_interval(years => n))::date < crm.today() then 1 else 0 end turns, birthday from b),
  t as (select c.id, c.phone, c.keep_in_touch_days every, crm.last_touch(c.id) last_at, c.created_at from crm.contacts c where c.archived_at is null and c.keep_in_touch_days is not null)
  select jsonb_build_object(
    'birthdays', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', crm.title_of('contact', id), 'phone', phone, 'on', day, 'turns', turns) order by day, id), '[]')
      from (select d.*, (birthday + make_interval(years => turns))::date as day from d) x where day <= crm.today() + coalesce((p ->> 'days')::int, 14)),
    'due_total', (select count(*) from t where coalesce(last_at, created_at) < now() - make_interval(days => every)),
    'due', (select coalesce(jsonb_agg(j order by late desc, id), '[]') from (
      select id, now() - coalesce(last_at, created_at) - make_interval(days => every) late, jsonb_build_object('id', id, 'title', crm.title_of('contact', id), 'phone', phone, 'every', every, 'last_at', last_at) j
      from t where coalesce(last_at, created_at) < now() - make_interval(days => every) order by late desc, id limit 20) x)) $$;

alter function crm.r_dashboard(jsonb) rename to r_dashboard_1;
create function crm.r_dashboard(p jsonb) returns jsonb language sql stable set search_path = '' as $$ select crm.r_dashboard_1(p) || jsonb_build_object('touch', crm.r_touch('{}')) $$;

revoke all on all functions in schema crm from public;
