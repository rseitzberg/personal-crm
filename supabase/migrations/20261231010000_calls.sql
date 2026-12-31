-- Calls, there and back. A task can say what to listen for and what to ask; a call keeps consent, a transcript and
-- what it covered; and the bots that asked for it, or follow the person, company or deal, can collect the result.
-- As before, what earlier files made is wrapped or patched, not edited.

alter table crm.tasks
  add column watch_words text[], add column watch_notes text, add column cues text, add column questions text, add column asked text[],
  add column report_to text[], add column transcript text, add column findings text, add column consent text,
  add column consent_log jsonb not null default '[]', add column skipped_at timestamptz;
insert into crm.fields (object, key, label, type, position, options, standard, read_only) values
  ('task','watch_words','Words to listen for','list',21,'[]',true,false),
  ('task','watch_notes','What to note from the call','longtext',22,'[]',true,false),
  ('task','cues','Cue cards','longtext',23,'[]',true,false),
  ('task','questions','Questions to ask','longtext',24,'[]',true,false),
  ('task','asked','Questions asked','list',25,'[]',true,false),
  ('task','report_to','Also tell these bots','list',26,'[]',true,false),
  ('task','transcript','Transcript','longtext',27,'[]',true,false),
  ('task','findings','What the call covered','longtext',28,'[]',true,false),
  ('task','consent','Recording consent','enum',29,'[{"value":"asked","label":"Asked"},{"value":"agreed","label":"Agreed"},{"value":"refused","label":"Refused"},{"value":"withdrawn","label":"Withdrawn"}]',true,true),
  ('task','skipped_at','Skipped in the queue','datetime',30,'[]',true,false);
update crm.fields set options = options || '[{"value":"withdrawn","label":"Withdrawn"}]'
  where object = 'contact' and key = 'recording_consent' and not options @> '[{"value":"withdrawn"}]';

-- ---------------------------------------------------------------- who follows what, and what waits for them
create table crm.follows (
  id uuid primary key default gen_random_uuid(),
  bot_id uuid not null references crm.bots(id),
  object text not null check (object in ('contact', 'company', 'deal')),
  record_id uuid not null,
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create unique index follows_once on crm.follows (bot_id, object, record_id) where archived_at is null;
create index on crm.follows (object, record_id);
-- A report only points at the task or the timeline entry; what it says is read when the bot asks, so it is never stale.
create table crm.reports (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  bot_id uuid not null references crm.bots(id),
  task_id uuid references crm.tasks(id),
  activity_id uuid references crm.activities(id),
  why text not null check (why in ('assigned', 'named', 'following')),
  at timestamptz not null default now(),
  seen_at timestamptz,
  check (num_nonnulls(task_id, activity_id) = 1)
);
create unique index reports_task on crm.reports (bot_id, task_id) where seen_at is null and task_id is not null;
create unique index reports_activity on crm.reports (bot_id, activity_id) where activity_id is not null;
create index on crm.reports (task_id);
alter table crm.follows enable row level security;
alter table crm.follows force row level security;
create policy ours on crm.follows to crm_migrator using (true) with check (true);
revoke all on crm.follows from public, anon, authenticated;
alter table crm.reports enable row level security;
alter table crm.reports force row level security;
create policy ours on crm.reports to crm_migrator using (true) with check (true);
revoke all on crm.reports from public, anon, authenticated;
create trigger a_log after insert or update or delete on crm.follows for each row execute function crm.log_row();

-- Who hears how a task went: the bot that queued it, those it names, and those following the person,
-- their companies, the company or the deal.
create function crm.task_bots(t crm.tasks) returns table (bot_id uuid, name text, why text) language sql stable set search_path = '' as $$
  select b.id, b.name, case when b.name = t.source_agent then 'assigned'
      when lower(b.name) in (select lower(x) from unnest(t.report_to) x) then 'named' else 'following' end
  from crm.bots b where b.revoked_at is null and (b.name = t.source_agent
    or lower(b.name) in (select lower(x) from unnest(t.report_to) x)
    or exists (select 1 from crm.follows f where f.bot_id = b.id and f.archived_at is null and (
         (f.object = 'contact' and f.record_id = t.contact_id)
      or (f.object = 'company' and (f.record_id = t.company_id or f.record_id in (select l.company_id from crm.links l where l.contact_id = t.contact_id and l.company_id is not null)))
      or (f.object = 'deal' and f.record_id = t.deal_id)))) $$;

create function crm.report_task() returns trigger language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('crm.undoing', true), '') = 'on' or new.status <> 'completed' or new.archived_at is not null then return null; end if;
  if tg_op = 'UPDATE' then
    if old.status = 'completed' and row(old.outcome, old.next_step, old.next_date, old.findings, old.transcript)
       is not distinct from row(new.outcome, new.next_step, new.next_date, new.findings, new.transcript) then return null; end if;
  end if;
  insert into crm.reports (bot_id, task_id, why)
    select x.bot_id, new.id, x.why from crm.task_bots(new) x
    -- a bot is not told what it did itself
    where not (crm.actor_kind() = 'bot' and x.name = crm.actor())
    on conflict (bot_id, task_id) where seen_at is null and task_id is not null do update set at = now(), why = excluded.why;
  return null;
end $$;
create trigger c_report after insert or update on crm.tasks for each row execute function crm.report_task();

-- A call, email, meeting or message written down without a task reaches the followers too.
create function crm.report_entry() returns trigger language plpgsql set search_path = '' as $$
declare a crm.activities;
begin
  if new.object = 'task' then return null; end if;
  select * into a from crm.activities where id = new.activity_id;
  -- not an import, not a copy made by a merge, and not what finishing a task wrote down
  if a.kind not in ('call', 'email', 'meeting', 'text', 'social') or a.data ? 'import'
     or a.change_id is distinct from nullif(current_setting('crm.change_id', true), '')::uuid
     or exists (select 1 from crm.activity_links l where l.activity_id = a.id and l.object = 'task') then return null; end if;
  insert into crm.reports (bot_id, activity_id, why)
    select distinct f.bot_id, a.id, 'following' from crm.follows f join crm.bots b on b.id = f.bot_id
    where f.archived_at is null and b.revoked_at is null and not (crm.actor_kind() = 'bot' and b.name = crm.actor())
      and ((f.object = new.object and f.record_id = new.object_id)
        or (new.object = 'contact' and f.object = 'company' and f.record_id in (select l.company_id from crm.links l where l.contact_id = new.object_id and l.company_id is not null)))
    on conflict (bot_id, activity_id) where activity_id is not null do nothing;
  return null;
end $$;
create trigger c_report after insert on crm.activity_links for each row execute function crm.report_entry();

-- Lines of a transcript that hold each word or phrase. Worked out when asked, so a word added after the call is found too.
create function crm.matched(said text, words text[]) returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('word', u.w, 'lines', (
      select coalesce(jsonb_agg(left(q.line, 300) order by q.k), '[]') from (
        select x.line, x.k from regexp_split_to_table(coalesce(said, ''), '\n+|(?<=[.!?])\s+') with ordinality x(line, k)
        where x.line ~* (case when u.w ~ '^[[:alnum:]]' then '\m' else '' end || regexp_replace(u.w, '([^[:alnum:][:space:]])', '\\\1', 'g'))
        order by x.k limit 5) q)) order by u.n), '[]')
  from unnest(words) with ordinality u(w, n) $$;

-- A report stands while its task is still finished, or its entry was not taken back.
create function crm.open_reports(p_bot uuid) returns setof crm.reports language sql stable set search_path = '' as $$
  select r.* from crm.reports r where r.bot_id = p_bot and r.seen_at is null
    and (exists (select 1 from crm.tasks t where t.id = r.task_id and t.status = 'completed' and t.archived_at is null)
      or exists (select 1 from crm.activities a where a.id = r.activity_id and a.retracted_at is null)) $$;

create function crm.report_json(r crm.reports) returns jsonb language plpgsql stable set search_path = '' as $$
declare t crm.tasks; a crm.activities; done record;
begin
  if r.activity_id is not null then
    select * into a from crm.activities where id = r.activity_id;
    return jsonb_strip_nulls(jsonb_build_object('report_id', r.id, 'at', r.at, 'why', r.why, 'kind', 'entry',
      'entry', jsonb_build_object('id', a.id, 'kind', a.kind, 'at', a.at, 'title', a.title, 'text', left(a.body, 4000), 'outcome', a.data -> 'outcome', 'direction', a.data -> 'direction', 'by', a.actor, 'by_kind', a.actor_kind),
      'on', (select jsonb_agg(crm.brief(l.object, l.object_id)) from crm.activity_links l where l.activity_id = a.id)));
  end if;
  select * into t from crm.tasks where id = r.task_id;
  select x.actor, x.actor_kind into done from crm.activities x join crm.activity_links l on l.activity_id = x.id
    where x.kind = 'task_completed' and l.object = 'task' and l.object_id = t.id order by x.seq desc limit 1;
  return jsonb_strip_nulls(jsonb_build_object('report_id', r.id, 'at', r.at, 'why', r.why, 'kind', 'task',
    'task_id', t.id, 'task_type', t.task_type, 'title', t.title, 'source_ref', t.source_ref,
    'contact', crm.brief('contact', t.contact_id), 'company', crm.brief('company', t.company_id), 'deal', crm.brief('deal', t.deal_id),
    'outcome', t.outcome, 'next_step', t.next_step, 'next_date', t.next_date, 'completed_at', t.completed_at, 'by', done.actor, 'by_kind', done.actor_kind,
    'findings', t.findings, 'consent', t.consent, 'has_transcript', t.transcript is not null, 'watch_notes', t.watch_notes,
    'matched', case when cardinality(t.watch_words) > 0 then crm.matched(t.transcript, t.watch_words) end,
    'asked', case when cardinality(t.asked) > 0 then to_jsonb(t.asked) end));
end $$;

create function crm.r_reports(p_bot uuid) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(crm.report_json(r) order by r.at, r.seq), '[]')
  from (select * from crm.open_reports(p_bot) o order by o.at, o.seq limit 50) r $$;

-- For the owner: who will hear about a task, and whether they have collected it.
create function crm.who_hears(t crm.tasks) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('bot', x.name, 'why', x.why, 'sent_at', r.at, 'collected_at', r.seen_at)) order by x.name), '[]')
  from crm.task_bots(t) x
  left join lateral (select z.at, z.seen_at from crm.reports z where z.bot_id = x.bot_id and z.task_id = t.id and t.status = 'completed' order by z.seq desc limit 1) r on true $$;

-- ---------------------------------------------------------------- the new steps
create function crm.consent_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare i uuid; s text := op ->> 'state'; c uuid;
begin
  if crm.actor_kind() <> 'owner' then raise exception 'not_allowed: only the owner records consent'; end if;
  if s is null or s not in ('asked', 'agreed', 'refused', 'withdrawn') then raise exception 'bad_value: state is asked, agreed, refused or withdrawn'; end if;
  i := crm.live_id('task', crm.ref(refs, op ->> 'id'));
  update crm.tasks set consent = s, consent_log = consent_log || jsonb_build_object('state', s, 'at', now(), 'by', crm.actor())
    where id = i and archived_at is null returning contact_id into c;
  if not found then raise exception 'not_found: that task is archived'; end if;
  if s <> 'asked' and c is not null then
    update crm.contacts set recording_consent = case s when 'agreed' then 'yes' when 'refused' then 'no' else 'withdrawn' end where id = c and archived_at is null;
  end if;
  return jsonb_build_object('object', 'task', 'id', i);
end $$;

create function crm.follow_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare obj text := op ->> 'object'; i uuid; who text := nullif(btrim(op ->> 'bot'), ''); b uuid; f uuid;
begin
  if obj is null or obj not in ('contact', 'company', 'deal') then raise exception 'bad_value: a bot follows a contact, a company or a deal'; end if;
  if crm.actor_kind() = 'bot' then
    if lower(who) <> lower(crm.actor()) then raise exception 'not_allowed: a bot can only follow for itself'; end if;
    who := crm.actor();
  end if;
  if who is null then raise exception 'bad_value: say which bot, with "bot"'; end if;
  select id into b from crm.bots where lower(name) = lower(who) and revoked_at is null;
  if b is null then raise exception 'not_found: there is no bot "%"', left(who, 60); end if;
  i := crm.live_id(obj, crm.ref(refs, op ->> 'id'));
  select id into f from crm.follows where bot_id = b and object = obj and record_id = i and archived_at is null;
  if op ->> 'op' = 'unfollow' then
    if f is null then raise exception 'not_found: that bot is not following it'; end if;
    update crm.follows set archived_at = now() where id = f;
  elsif f is null then
    insert into crm.follows (bot_id, object, record_id, created_by) values (b, obj, i, crm.actor()) returning id into f;
  end if;
  return jsonb_build_object('follow', f);
end $$;

-- Who followed the merged-away record now follows the one that stays.
create function crm.merge_follows(obj text, keep uuid, lose uuid) returns void language sql set search_path = '' as $$
  update crm.follows f set archived_at = now() where f.object = obj and f.record_id = lose and f.archived_at is null
    and exists (select 1 from crm.follows k where k.bot_id = f.bot_id and k.object = obj and k.record_id = keep and k.archived_at is null);
  update crm.follows set record_id = keep where object = obj and record_id = lose and archived_at is null; $$;

alter function crm.op_class(jsonb) rename to op_class_4;
create function crm.op_class(op jsonb) returns text language sql immutable set search_path = '' as $$
  select case when op ->> 'op' = 'consent' then 'details' when op ->> 'op' in ('follow', 'unfollow') then 'links' else crm.op_class_4(op) end $$;

alter function crm.run_op(jsonb, jsonb) rename to run_op_4;
create function crm.run_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare r jsonb; keep uuid; lose uuid;
begin
  if op ->> 'op' = 'consent' then return crm.consent_op(op, refs); end if;
  if op ->> 'op' in ('follow', 'unfollow') then return crm.follow_op(op, refs); end if;
  if op ->> 'op' = 'merge' and op ->> 'object' in ('contact', 'company') then
    keep := crm.live_id(op ->> 'object', op ->> 'keep'); lose := crm.live_id(op ->> 'object', op ->> 'lose');
  end if;
  r := crm.run_op_4(op, refs);
  if lose is not null then perform crm.merge_follows(op ->> 'object', keep, lose); end if;
  return r;
end $$;

alter function crm.r_record(jsonb) rename to r_record_3;
create function crm.r_record(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare r jsonb := crm.r_record_3(p); obj text := p ->> 'object'; i uuid := (r -> 'record' ->> 'id')::uuid; t crm.tasks;
begin
  if obj = 'task' then
    select * into t from crm.tasks where id = i;
    return r || jsonb_build_object('told', crm.who_hears(t), 'matched', crm.matched(t.transcript, t.watch_words));
  end if;
  return r || jsonb_build_object('followers', (select coalesce(jsonb_agg(b.name order by b.name), '[]') from crm.follows f join crm.bots b on b.id = f.bot_id
    where f.object = obj and f.record_id = i and f.archived_at is null and b.revoked_at is null));
end $$;

-- The new door for bots, the hint that something waits there, room for a transcript, and a timeline that
-- does not copy one. Each line is put into the function that needs it. It stops if any of them is not there.
do $do$
declare x record; def text;
begin
  for x in select * from (values
    ('crm.bot_action(crm.bots,text,jsonb)', $a$when 'withdraw' then$a$, $b$when 'reports' then
    update crm.reports set seen_at = now() where bot_id = b.id and seen_at is null
      and (id::text = lower(args ->> 'id') or id::text in (select lower(v) from jsonb_array_elements_text(case when jsonb_typeof(args -> 'ids') = 'array' then args -> 'ids' else '[]' end) v));
    return crm.r_reports(b.id);
  when 'withdraw' then$b$),
    ('crm_api.bot(text,text,jsonb)', $a$if n > 0 then r := r || jsonb_build_object('handoffs_waiting', n); end if;$a$, $b$if n > 0 then r := r || jsonb_build_object('handoffs_waiting', n); end if;
    select count(*) into n from crm.open_reports(b.id);
    if n > 0 then r := r || jsonb_build_object('reports_waiting', n); end if;$b$),
    ('crm.check_value(crm.fields,jsonb)', $a$if length(t) > 20000 then$a$, $b$if length(t) > (case when f.key = 'transcript' then 200000 else 20000 end) then$b$),
    ('crm.tell_timeline()', $a$f.key not in ('stage_id', 'status', 'snoozed_until')$a$, $b$f.key not in ('stage_id', 'status', 'snoozed_until', 'transcript', 'findings', 'asked', 'skipped_at')$b$)) v(fn, old, new)
  loop
    def := pg_get_functiondef(x.fn::regprocedure);
    if position(x.old in def) = 0 then raise exception '% does not hold: %', x.fn, x.old; end if;
    execute replace(def, x.old, x.new);
  end loop;
end $do$;

revoke all on all functions in schema crm from public;
