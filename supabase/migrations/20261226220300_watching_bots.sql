-- Watching over the bots: a guard that stops one stuck in a loop, news for the owner about what bots
-- saved, and suggestions the owner sends back.

-- What a new row would be called if numbers and punctuation did not count, so that "Test 1" and "Test 2" are the same.
create function crm.look_key(tbl text, r jsonb) returns text language sql stable set search_path = '' as $$
  select tbl || ':' || nullif(regexp_replace(lower(case tbl
      when 'contacts' then coalesce(nullif(concat_ws(' ', r ->> 'first_name', r ->> 'last_name'), ''), r ->> 'email')
      when 'tasks' then r ->> 'title' when 'activities' then concat_ws(' ', r ->> 'title', r ->> 'body') else r ->> 'name' end), '[[:digit:][:punct:][:space:]]+', '', 'g'), '')
    -- the same task or note for different people is ordinary work
    || case tbl when 'tasks' then concat_ws(',', '', r ->> 'contact_id', r ->> 'company_id', r ->> 'deal_id')
      when 'activities' then ',' || coalesce((select string_agg(l.object_id::text, ',' order by l.object_id) from crm.activity_links l where l.activity_id = (r ->> 'id')::uuid), '') else '' end $$;

-- An error message or a placeholder where a name belongs. A real person can be called Null, so this only makes a change wait.
create function crm.looks_wrong(tbl text, r jsonb) returns text language sql immutable set search_path = '' as $$
  select left(v, 80) from (
    select v, true named from unnest(case tbl when 'contacts' then array[r ->> 'first_name', r ->> 'last_name', r ->> 'job_title', r ->> 'address'] when 'companies' then array[r ->> 'name', r ->> 'industry', r ->> 'address']
      when 'deals' then array[r ->> 'name'] when 'tasks' then array[r ->> 'title'] end) v
    union all select v, false from unnest(case tbl when 'activities' then array[r ->> 'body'] when 'tasks' then array[r ->> 'description', r ->> 'reasoning', r ->> 'suggested_script'] when 'companies' then array[r ->> 'description'] end) v) x
  where v ~* '^\s*(error:|\w*(error|exception):|traceback|exception in|http(/[\d.]+)? ?[45]\d\d\b|[45]\d\d (bad|unauthorized|forbidden|not found|internal|too many|service|gateway)|<!doctype|<html|\{\s*"?error|\[object object\])'
    or (named and (v ~* '^\s*(null|undefined|nan|n/?a|none|error|unknown error|unauthorized|forbidden|access denied|not found|bad gateway|test|lorem ipsum.*)\s*$'
      or v ~* '(internal server error|too many requests|rate limit(ed)? exceeded|request timed out|bad gateway|status code [45]\d\d)'))
  limit 1 $$;

-- Why this change should wait, and whether the bot should stop. Called while the change is still undecided.
create function crm.guard(p_bot uuid, p_change uuid, p_ops jsonb, out why text, out stop boolean) language plpgsql set search_path = '' as $$
declare since timestamptz; n int; k text;
begin
  stop := false;
  select greatest(b.guard_from, now() - interval '1 hour') into since from crm.bots b where b.id = p_bot;
  select count(*) into n from crm.changes c where c.bot_id = p_bot and c.created_at > since and c.ops = p_ops;
  if n >= 2 then why := format('It sent exactly the same change %s times within an hour.', n + 1); stop := true; return; end if;

  select z.title, z.n into k, n from (
      select min(coalesce(r.after ->> 'name', r.after ->> 'title', nullif(concat_ws(' ', r.after ->> 'first_name', r.after ->> 'last_name'), ''), r.after ->> 'email', left(r.after ->> 'body', 60))) filter (where r.change_id = p_change) title,
        count(distinct r.change_id) n
      from crm.change_rows r left join crm.changes c on c.id = r.change_id
      where r.before is null and (r.tbl in ('contacts', 'companies', 'deals', 'tasks') or (r.tbl = 'activities' and r.after ->> 'kind' in ('note', 'call', 'email', 'meeting')))
        and (r.change_id = p_change or (c.bot_id = p_bot and c.created_at > since))
      group by crm.look_key(r.tbl, r.after) having crm.look_key(r.tbl, r.after) is not null and bool_or(r.change_id = p_change)) z
    order by z.n desc limit 1;
  if n >= 4 then why := format('It added nearly the same thing %s times within an hour, such as "%s".', n, k); stop := true; return; end if;

  select z.title, z.n into k, n from (
      select min(coalesce(r.after ->> 'name', r.after ->> 'title', nullif(concat_ws(' ', r.after ->> 'first_name', r.after ->> 'last_name'), ''), 'a record')) title, count(distinct r.change_id) n
      from crm.change_rows r left join crm.changes c on c.id = r.change_id
      where r.before is not null and r.tbl in ('contacts', 'companies', 'deals', 'tasks') and (r.change_id = p_change or (c.bot_id = p_bot and c.created_at > since))
      group by r.row_id having bool_or(r.change_id = p_change)) z
    order by z.n desc limit 1;
  if n >= 10 then why := format('It changed "%s" %s times within an hour.', k, n); stop := true; return; end if;

  select crm.looks_wrong(r.tbl, r.after) into k from crm.change_rows r where r.change_id = p_change and r.after is not null and crm.looks_wrong(r.tbl, r.after) is not null
    and (r.before is null or crm.looks_wrong(r.tbl, r.before) is null) order by r.id limit 1;
  if k is not null then
    why := format('This looks like an error message or a placeholder, not real data: "%s".', k);
    stop := (select count(*) >= 2 from crm.changes c where c.bot_id = p_bot and c.created_at > since and 'looks_wrong' = any (c.waits_for));
    if stop then why := why || ' It is the third one within an hour.'; end if;
  end if;
end $$;

create function crm.stop_bot(p_bot uuid, p_why text) returns void language sql set search_path = '' as $$
  update crm.bots set paused_at = now(), paused_why = p_why where id = p_bot and paused_at is null $$;

-- ---------------------------------------------------------------- news and suggestions
-- What a change did, in one line per record or note.
create function crm.told(p_change uuid) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(j order by o), '[]') from (
    select min(r.id) o, jsonb_build_object('object', x.obj, 'id', r.row_id, 'title', crm.title_of(x.obj, r.row_id), 'did',
        case when bool_or(r.before is null) then 'added' when bool_or(r.after ->> 'merged_into' is not null) then 'merged' when bool_or(r.after ->> 'archived_at' is not null) then 'archived' else 'changed' end) j
      from crm.change_rows r join (values ('contacts', 'contact'), ('companies', 'company'), ('deals', 'deal'), ('tasks', 'task')) x(tbl, obj) on x.tbl = r.tbl
      where r.change_id = p_change group by x.obj, r.row_id
    union all
    select r.id, jsonb_build_object('object', l.object, 'id', l.object_id, 'title', crm.title_of(l.object, l.object_id), 'did', r.after ->> 'kind', 'text', left(r.after ->> 'body', 200))
      from crm.change_rows r left join lateral (select * from crm.activity_links z where z.activity_id = r.row_id order by z.object <> 'contact', z.object limit 1) l on true
      where r.change_id = p_change and r.tbl = 'activities' and r.before is null and r.after ->> 'kind' in ('note', 'call', 'email', 'meeting')
    order by 1 limit 6) q $$;

-- Saved by a bot without asking, and not looked at yet.
create function crm.r_news(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  with n as (select * from crm.changes c where c.actor_kind = 'bot' and c.status = 'applied' and c.decided_at is null and c.seen_at is null)
  select jsonb_build_object('total', (select count(*) from n), 'items', coalesce((select jsonb_agg(crm.change_json(x, false) || jsonb_build_object('told', crm.told(x.id),
      'count', (select count(distinct r.row_id) from crm.change_rows r where r.change_id = x.id and (r.tbl in ('contacts', 'companies', 'deals', 'tasks') or (r.tbl = 'activities' and r.after ->> 'kind' in ('note', 'call', 'email', 'meeting'))))) order by x.seq desc)
    from crm.changes x where x.id in (select n.id from n order by n.seq desc limit least(coalesce((p ->> 'limit')::int, 20), 50))), '[]'),
    'stopped', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'why', b.paused_why, 'at', b.paused_at,
        'change', (select c.id from crm.changes c where c.bot_id = b.id and c.status = 'pending' and c.guard is not null order by c.seq desc limit 1)) order by b.paused_at), '[]')
      from crm.bots b where b.paused_at is not null and b.revoked_at is null),
    'workflows', (select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'why', w.why)), '[]') from crm.workflows w where w.why is not null and w.archived_at is null)) $$;

-- What the owner sent back to a bot and it has not answered.
create function crm.r_feedback(p_bot uuid) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('review_id', c.id, 'source_ref', c.source_ref, 'you_did', crm.told(c.id), 'your_reason', c.reason, 'suggestion', c.feedback, 'at', c.feedback_at, 'status', crm.summary(c) ->> 'status') order by c.feedback_at), '[]')
  from crm.changes c where c.bot_id = p_bot and c.feedback is not null and c.feedback_done_at is null $$;

create function crm.send_back(p_id uuid, p_text text) returns void language plpgsql set search_path = '' as $$
begin
  if nullif(btrim(p_text), '') is null then raise exception 'bad_value: say what should change'; end if;
  update crm.changes set feedback = left(btrim(p_text), 2000), feedback_at = now(), feedback_done_at = null, feedback_reply = null, seen_at = coalesce(seen_at, now()) where id = p_id and bot_id is not null;
  if not found then raise exception 'not_found: that change did not come from a bot'; end if;
end $$;

create function crm.answer_feedback(p_bot uuid, p_id text, p_reply text) returns void language plpgsql set search_path = '' as $$
begin
  update crm.changes set feedback_done_at = now(), feedback_reply = left(p_reply, 2000) where bot_id = p_bot and id::text = lower(p_id) and feedback is not null;
  if not found then raise exception 'not_found: the owner sent nothing back about that change'; end if;
end $$;
