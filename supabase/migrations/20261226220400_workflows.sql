-- Workflows: when something happens to a record, a list of steps runs for it.
--   trigger  {"on": "added" | "changed" | "matches", "field": key for changed, "filter": f}
--   steps    a list of {"do": ...}: task, note, update, add_to_segment, remove_from_segment, wait, if, hand_off
-- Every step that changes something is an ordinary change by "Workflow: <name>", so it is logged and can be undone.

-- ---------------------------------------------------------------- filling in a text
-- The record of another kind that belongs to this one: its primary company, and so on.
create function crm.linked_id(obj text, p uuid, other text) returns uuid language plpgsql stable set search_path = '' as $$
declare r uuid;
begin
  if other is null or other = obj then return p; end if;
  if obj = 'task' then execute format('select %I from crm.tasks where id = $1', other || '_id') into r using p; return r; end if;
  execute format('select l.%1$I from crm.links l join crm.%3$I x on x.id = l.%1$I where l.%2$I = $1 and x.archived_at is null order by l.is_primary desc, l.created_at limit 1',
    other || '_id', obj || '_id', crm.tbl(other)) into r using p;
  return r;
end $$;

-- A value the way a person would write it.
create function crm.say(f crm.fields, v jsonb) returns text language sql stable set search_path = '' as $$
  select case when v is null or v in ('null', '""', '[]') then null else case f.type
    when 'enum' then coalesce((select o ->> 'label' from jsonb_array_elements(f.options) o where o -> 'value' = v), v #>> '{}')
    when 'list' then (select string_agg(x, ', ') from jsonb_array_elements_text(v) x)
    when 'stage' then (select name from crm.stages where id::text = v #>> '{}')
    when 'pipeline' then (select name from crm.pipelines where id::text = v #>> '{}')
    when 'user' then (select name from crm.owners where user_id::text = v #>> '{}')
    when 'date' then to_char((v #>> '{}')::date, 'FMMonth FMDD, YYYY')
    when 'datetime' then to_char((v #>> '{}')::timestamptz at time zone crm.tz(), 'FMMonth FMDD, YYYY, FMHH12:MI AM')
    when 'boolean' then case v #>> '{}' when 'true' then 'Yes' else 'No' end
    when 'currency' then replace(to_char((v #>> '{}')::numeric, 'FM999,999,999,990.00'), '.00', '')
    else v #>> '{}' end end $$;

-- Puts the record's own values where a text says {{first_name}}, {{company.name}} or {{first_name|there}}.
-- Without a record it only checks that every name in it exists.
create function crm.fill(t text, obj text, p uuid default null) returns text language plpgsql stable set search_path = '' as $$
declare m text[]; o text; k text; f crm.fields; v text; r jsonb; rid uuid; bare text := t;
begin
  if t is null or strpos(t, '{{') = 0 then return t; end if;
  for m in select x from regexp_matches(t, '(\{\{\s*([a-z0-9_]+)(?:\.([a-z0-9_]+))?\s*(?:\|([^{}]*))?\}\})', 'g') x loop
    o := case when m[3] is null then obj else m[2] end; k := coalesce(m[3], m[2]); f := null;
    if crm.tbl(o) is null or (o = 'task' and obj <> 'task') then raise exception 'bad_text: "%" is not something this can fill in', m[1]; end if;
    if not (o = 'contact' and k = 'name') then
      select * into f from crm.fields x where x.object = o and x.key = k and x.archived_at is null and x.type <> 'record';
      if f.id is null then raise exception 'bad_text: % has no field "%"', o, k; end if;
    end if;
    bare := replace(bare, m[1], '');
    if p is not null then
      rid := crm.linked_id(obj, p, o); v := null;
      if rid is not null and f.id is null then v := crm.title_of(o, rid);
      elsif rid is not null then
        execute format('select crm.flat(to_jsonb(x)) from crm.%I x where id = $1', crm.tbl(o)) into r using rid;
        v := crm.say(f, r -> k);
      end if;
      t := replace(t, m[1], coalesce(v, btrim(m[4]), ''));
    end if;
  end loop;
  if p is null and strpos(bare, '{{') > 0 then raise exception 'bad_text: write a field as {{first_name}} or {{company.name}}'; end if;
  return t;
end $$;

-- ---------------------------------------------------------------- checking
create function crm.wait_of(s jsonb) returns interval language sql immutable set search_path = '' as $$
  select make_interval(mins => (coalesce((s ->> 'days')::numeric, 0) * 1440 + coalesce((s ->> 'hours')::numeric, 0) * 60 + coalesce((s ->> 'minutes')::numeric, 0))::int) $$;

create function crm.check_steps(obj text, steps jsonb, depth int default 0) returns int language plpgsql stable set search_path = '' as $$
declare s jsonb; n int := 0; tgt text; k text; g crm.segments;
begin
  if steps is null or jsonb_typeof(steps) <> 'array' then raise exception 'bad_steps: steps must be a list'; end if;
  if depth > 5 then raise exception 'bad_steps: too many branches inside each other'; end if;
  for s in select * from jsonb_array_elements(steps) loop
    n := n + 1; tgt := coalesce(s ->> 'on', obj);
    if s ->> 'do' in ('update', 'add_to_segment', 'remove_from_segment') and (crm.tbl(tgt) is null or (tgt = 'task' and obj <> 'task')) then
      raise exception 'bad_steps: a % has no linked "%"', obj, tgt; end if;
    case coalesce(s ->> 'do', '')
    when 'task' then
      if coalesce(btrim(s ->> 'title'), '') = '' then raise exception 'bad_steps: a task needs a title'; end if;
      foreach k in array array['title', 'description', 'reasoning', 'suggested_script'] loop perform crm.fill(s ->> k, obj); end loop;
      perform crm.clean_values('task', jsonb_strip_nulls(jsonb_build_object('task_type', s -> 'task_type', 'priority', s -> 'priority')), '{}');
      if coalesce((s ->> 'due_in_days')::numeric, 0) not between 0 and 3650 then raise exception 'bad_steps: due_in_days must be from 0 to 3650'; end if;
    when 'note' then
      if coalesce(btrim(s ->> 'text'), '') = '' then raise exception 'bad_steps: a note needs text'; end if;
      perform crm.fill(s ->> 'text', obj);
    when 'update' then
      if coalesce(s -> 'values', '{}') = '{}' then raise exception 'bad_steps: say what to change'; end if;
      perform crm.clean_values(tgt, s -> 'values', '{}');
    when 'add_to_segment', 'remove_from_segment' then
      g := crm.find_segment(s ->> 'segment');
      if g.object <> tgt then raise exception 'bad_steps: the segment "%" holds another kind of record', g.name; end if;
      if g.kind <> 'static' then raise exception 'bad_steps: "%" fills itself from its rules', g.name; end if;
    when 'wait' then
      if crm.wait_of(s) not between interval '1 minute' and interval '366 days' then raise exception 'bad_steps: wait from one minute to a year'; end if;
    when 'if' then
      if coalesce(s -> 'filter', '{}') = '{}' then raise exception 'bad_steps: a branch needs at least one rule'; end if;
      perform crm.filter_sql(obj, 'r', s -> 'filter');
      n := n + crm.check_steps(obj, coalesce(s -> 'then', '[]'), depth + 1) + crm.check_steps(obj, coalesce(s -> 'else', '[]'), depth + 1);
    when 'hand_off' then
      if coalesce(btrim(s ->> 'message'), '') = '' then raise exception 'bad_steps: tell the bot what to do'; end if;
      perform crm.fill(s ->> 'message', obj);
      if s ->> 'to' is not null and not exists (select 1 from crm.bots b where lower(b.name) = lower(s ->> 'to') and b.revoked_at is null) then raise exception 'not_found: no bot called "%"', s ->> 'to'; end if;
    else raise exception 'bad_steps: unknown step "%". Use task, note, update, add_to_segment, remove_from_segment, wait, if or hand_off', coalesce(s ->> 'do', 'none');
    end case;
  end loop;
  if depth = 0 and n not between 1 and 50 then raise exception 'bad_steps: a workflow has 1 to 50 steps'; end if;
  return n;
end $$;

create function crm.check_workflow(w crm.workflows) returns void language plpgsql stable set search_path = '' as $$
declare ev text := w.trigger ->> 'on'; f jsonb := coalesce(w.trigger -> 'filter', '{}');
begin
  if ev is null or ev not in ('added', 'changed', 'matches') then raise exception 'bad_trigger: "on" must be added, changed or matches'; end if;
  if ev = 'matches' and f = '{}' then raise exception 'bad_trigger: say what it must match'; end if;
  if ev = 'changed' and not exists (select 1 from crm.fields x where x.object = w.object and x.key = w.trigger ->> 'field' and x.archived_at is null) then
    raise exception 'unknown_field: % has no field "%"', w.object, coalesce(w.trigger ->> 'field', ''); end if;
  perform crm.filter_sql(w.object, 'r', f);
  perform crm.check_steps(w.object, w.steps);
end $$;

-- ---------------------------------------------------------------- operations
create function crm.workflow_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare what text := op ->> 'op'; w crm.workflows; ids uuid[]; n int := 0; p text;
begin
  if what = 'create_workflow' then
    if crm.tbl(coalesce(op ->> 'object', 'contact')) is null then raise exception 'unknown_object: %', op ->> 'object'; end if;
    insert into crm.workflows (name, object, trigger, steps, again, created_by)
      values (btrim(op ->> 'name'), coalesce(op ->> 'object', 'contact'), coalesce(op -> 'trigger', '{}'), coalesce(op -> 'steps', '[]'), coalesce((op ->> 'again')::boolean, false), crm.actor()) returning * into w;
    perform crm.check_workflow(w);
    return jsonb_build_object('workflow', w.id, 'id', w.id, 'state', w.state);
  end if;
  p := crm.ref(refs, op ->> 'id');
  select * into w from crm.workflows x where x.archived_at is null and (x.id::text = lower(p) or lower(x.name) = lower(btrim(p))) order by (x.id::text = lower(p)) desc limit 1;
  if w.id is null then raise exception 'not_found: no workflow "%"', coalesce(p, ''); end if;
  case what
  when 'update_workflow' then
    -- what the owner is asked to start must be what they see
    if crm.actor_kind() <> 'owner' and exists (select 1 from crm.changes c, jsonb_array_elements(c.ops) o where c.status in ('pending', 'failed') and c.id::text <> coalesce(current_setting('crm.change_id', true), '') and o ->> 'op' = 'start_workflow'
        and lower(btrim(o ->> 'id')) in (w.id::text, lower(w.name))) then
      raise exception 'locked: the owner is deciding whether to start "%". Withdraw that change first', w.name; end if;
    if w.state = 'active' and op ?| array['trigger', 'steps', 'again'] then raise exception 'locked: pause "%" before you change what it does', w.name; end if;
    update crm.workflows set name = coalesce(btrim(op ->> 'name'), name), trigger = coalesce(op -> 'trigger', trigger), steps = coalesce(op -> 'steps', steps), again = coalesce((op ->> 'again')::boolean, again)
      where id = w.id returning * into w;
    perform crm.check_workflow(w);
  when 'start_workflow' then
    perform crm.check_workflow(w);
    update crm.workflows set state = 'active', why = null, active_since = now() where id = w.id returning * into w;
    delete from crm.workflow_inside where workflow_id = w.id;
    execute format('select coalesce(array_agg(r.id), ''{}'') from crm.%I r where r.archived_at is null and %s', crm.tbl(w.object), crm.filter_sql(w.object, 'r', w.trigger -> 'filter')) into ids;
    if w.trigger ->> 'on' = 'matches' then insert into crm.workflow_inside select w.id, x from unnest(ids) x; end if;
    if (op ->> 'existing')::boolean then n := crm.start_runs(w, ids, 0, true); end if;
    return jsonb_build_object('workflow', w.id, 'id', w.id, 'state', w.state, 'started_for', n);
  when 'pause_workflow' then update crm.workflows set state = 'paused', why = null where id = w.id returning * into w;
  when 'archive_workflow' then update crm.workflows set archived_at = now() where id = w.id;
  end case;
  return jsonb_build_object('workflow', w.id, 'id', w.id, 'state', w.state);
end $$;

-- ---------------------------------------------------------------- setting them off
-- The CRM pauses a workflow that gets out of hand, and Home says why. Work already under way waits.
create function crm.stop_workflow(p uuid, p_why text) returns void language sql set search_path = '' as $$
  update crm.workflows set state = 'paused', why = left(p_why, 500) where id = p $$;

create function crm.start_runs(w crm.workflows, ids uuid[], p_depth int, p_existing boolean default false) returns int language plpgsql set search_path = '' as $$
declare n int; recent int; go_ uuid[];
begin
  select array_agg(distinct x) into go_ from unnest(ids) x
    where not exists (select 1 from crm.workflow_runs r where r.workflow_id = w.id and r.record_id = x and (r.state = 'running' or not w.again));
  n := coalesce(cardinality(go_), 0);
  if n = 0 then return 0; end if;
  if p_depth >= 5 then perform crm.stop_workflow(w.id, 'Workflows kept setting each other off.'); return 0; end if;
  select count(*) into recent from crm.workflow_runs r where r.workflow_id = w.id and not r.existing and r.started_at >= greatest(w.active_since, now() - interval '1 hour');
  if not p_existing and recent + n > 100 then
    perform crm.stop_workflow(w.id, format('%s records set it off within an hour, and the limit is 100. It did not start for the last %s.', recent + n, n)); return 0;
  end if;
  insert into crm.workflow_runs (workflow_id, record_id, rest, depth, existing) select w.id, x, w.steps, p_depth, p_existing from unnest(go_) x;
  return n;
end $$;

-- Which records match now that did not before. Without ids it looks at all of them.
create function crm.scan(w crm.workflows, ids uuid[], p_depth int) returns void language plpgsql set search_path = '' as $$
declare hit uuid[]; fresh uuid[];
begin
  execute format('select coalesce(array_agg(r.id), ''{}'') from crm.%I r where r.archived_at is null and ($1 is null or r.id = any ($1)) and %s', crm.tbl(w.object), crm.filter_sql(w.object, 'r', w.trigger -> 'filter')) into hit using ids;
  delete from crm.workflow_inside i where i.workflow_id = w.id and (ids is null or i.record_id = any (ids)) and not i.record_id = any (hit);
  with x as (insert into crm.workflow_inside select w.id, h from unnest(hit) h on conflict do nothing returning record_id) select array_agg(record_id) into fresh from x;
  perform crm.start_runs(w, fresh, p_depth);
end $$;

-- After a change is saved: start what it sets off, then run what can run at once.
create function crm.set_off(p_change uuid) returns void language plpgsql set search_path = '' as $$
declare w crm.workflows; ids uuid[]; k text; d int := coalesce(nullif(current_setting('crm.depth', true), ''), '0')::int;
begin
  for w in select * from crm.workflows x where x.state = 'active' and x.archived_at is null order by x.created_at loop
    begin
      k := w.trigger ->> 'field';
      if w.trigger ->> 'on' = 'matches' then
        -- records it touched, and those whose links, notes or segments it touched; the rest is found by the next tick
        select array_agg(distinct z) into ids from (
          select r.row_id z from crm.change_rows r where r.change_id = p_change and r.tbl = crm.tbl(w.object)
          union select (coalesce(r.after, r.before) ->> 'object_id')::uuid from crm.change_rows r where r.change_id = p_change and r.tbl = 'activity_links' and coalesce(r.after, r.before) ->> 'object' = w.object
          union select (coalesce(r.after, r.before) ->> 'record_id')::uuid from crm.change_rows r where r.change_id = p_change and r.tbl = 'segment_members'
          union select (coalesce(r.after, r.before) ->> (w.object || '_id'))::uuid from crm.change_rows r where r.change_id = p_change and r.tbl = 'links') q where z is not null;
        if ids is not null then perform crm.scan(w, ids, d); end if;
      else
        select array_agg(distinct r.row_id) into ids from crm.change_rows r where r.change_id = p_change and r.tbl = crm.tbl(w.object) and r.after is not null
          and case w.trigger ->> 'on' when 'added' then r.before is null
            else coalesce(crm.flat(r.after) -> k, 'null') is distinct from coalesce(crm.flat(coalesce(r.before, '{}')) -> k, 'null') end;
        if ids is not null then
          execute format('select array_agg(r.id) from crm.%I r where r.archived_at is null and r.id = any ($1) and %s', crm.tbl(w.object), crm.filter_sql(w.object, 'r', w.trigger -> 'filter')) into ids using ids;
          perform crm.start_runs(w, ids, d);
        end if;
      end if;
    -- a workflow that no longer works must never get in the way of saving
    exception when others then perform crm.stop_workflow(w.id, 'It no longer works: ' || sqlerrm);
    end;
  end loop;
  perform crm.run_due();
end $$;

-- ---------------------------------------------------------------- running
create function crm.run_due(p_limit int default 25) returns int language plpgsql set search_path = '' as $$
declare r crm.workflow_runs; w crm.workflows; s jsonb; n int := 0; rid uuid; tgt uuid; o text; op jsonb; c crm.changes; said text; hit boolean; rest_ jsonb; due timestamptz; gone boolean; t timestamptz;
begin
  if coalesce(current_setting('crm.running', true), '') = 'on' then return 0; end if; -- the loop below is already at it
  perform set_config('crm.running', 'on', true);
  while n < p_limit loop
    select x.* into r from crm.workflow_runs x join crm.workflows y on y.id = x.workflow_id
      where x.state = 'running' and x.due_at <= now() and y.state = 'active' and y.archived_at is null order by x.due_at, x.id limit 1 for update of x skip locked;
    exit when not found;
    n := n + 1; s := r.rest -> 0; rest_ := r.rest - 0; due := now(); op := null; c := null; said := null;
    select * into w from crm.workflows where id = r.workflow_id;
    if s is null then update crm.workflow_runs set state = 'done', ended_at = now() where id = r.id; n := n - 1; continue; end if;
    begin
      rid := crm.live_id(w.object, r.record_id::text); -- follows a merge
      execute format('select archived_at is not null from crm.%I where id = $1', crm.tbl(w.object)) into gone using rid;
      if gone then
        update crm.workflow_runs set state = 'stopped', ended_at = now() where id = r.id;
        insert into crm.workflow_log (run_id, step, result) values (r.id, s ->> 'do', 'Stopped: the record is archived'); continue;
      end if;
      o := coalesce(s ->> 'on', w.object);
      case s ->> 'do'
      when 'wait' then
        due := now() + crm.wait_of(s); said := 'Waits until ' || to_char(due at time zone crm.tz(), 'FMMonth FMDD, FMHH12:MI AM');
      when 'if' then
        execute format('select exists (select 1 from crm.%I r where r.id = $1 and %s)', crm.tbl(w.object), crm.filter_sql(w.object, 'r', s -> 'filter')) into hit using rid;
        rest_ := coalesce(s -> case when hit then 'then' else 'else' end, '[]') || rest_; said := case when hit then 'Yes' else 'No' end;
      when 'hand_off' then
        insert into crm.handoffs (run_id, bot_id, object, record_id, message) values (r.id, (select b.id from crm.bots b where lower(b.name) = lower(s ->> 'to')), w.object, rid, crm.fill(s ->> 'message', w.object, rid));
        said := 'Handed to ' || coalesce(s ->> 'to', 'the first bot that asks');
      when 'task' then
        t := (date_trunc('day', now() at time zone crm.tz()) + make_interval(days => coalesce((s ->> 'due_in_days')::int, 0)) + interval '17 hours') at time zone crm.tz();
        op := jsonb_build_object('op', 'create', 'object', 'task', 'values', jsonb_strip_nulls(jsonb_build_object('title', crm.fill(s ->> 'title', w.object, rid), 'task_type', s -> 'task_type', 'priority', s -> 'priority', 'due_at', t,
          'description', crm.fill(s ->> 'description', w.object, rid), 'reasoning', crm.fill(s ->> 'reasoning', w.object, rid), 'suggested_script', crm.fill(s ->> 'suggested_script', w.object, rid), 'source_agent', 'Workflow: ' || w.name,
          'contact_id', crm.linked_id(w.object, rid, 'contact'), 'company_id', crm.linked_id(w.object, rid, 'company'), 'deal_id', crm.linked_id(w.object, rid, 'deal'))));
      when 'note' then
        op := jsonb_build_object('op', 'log', 'text', crm.fill(s ->> 'text', w.object, rid), 'on', jsonb_build_array(jsonb_build_object('object', w.object, 'id', rid)));
      else
        tgt := crm.linked_id(w.object, rid, o);
        if tgt is null then said := 'Skipped: there is no linked ' || o;
        elsif s ->> 'do' = 'update' then op := jsonb_build_object('op', 'update', 'object', o, 'id', tgt, 'values', s -> 'values');
        else op := jsonb_build_object('op', case s ->> 'do' when 'add_to_segment' then 'segment_add' else 'segment_remove' end, 'id', (crm.find_segment(s ->> 'segment')).id, 'records', jsonb_build_array(tgt)); end if;
      end case;
      if op is not null then
        perform set_config('crm.depth', (r.depth + 1)::text, true);
        c := crm.submit('system', 'Workflow: ' || w.name, null, jsonb_build_array(op), jsonb_build_object('reason', 'A step of the workflow "' || w.name || '"'));
        said := 'Done';
      end if;
      insert into crm.workflow_log (run_id, step, result, change_id) values (r.id, s ->> 'do', said, c.id);
      update crm.workflow_runs set rest = rest_, due_at = due where id = r.id;
    exception when others then
      update crm.workflow_runs set state = 'failed', ended_at = now() where id = r.id;
      insert into crm.workflow_log (run_id, step, result) values (r.id, s ->> 'do', 'Failed: ' || regexp_replace(sqlerrm, '^(step \d+: )?([a-z_]+: )?', ''));
    end;
  end loop;
  perform set_config('crm.running', 'off', true), set_config('crm.depth', '', true);
  return n;
end $$;

-- Looks for records that match by now, also through time passing, and runs what is due.
create function crm.tick(p_calm boolean default false) returns int language plpgsql set search_path = '' as $$
declare w crm.workflows;
begin
  if not pg_try_advisory_xact_lock(hashtext('crm.tick')) then return 0; end if; -- someone else is doing it
  if p_calm and (select (value #>> '{}')::timestamptz > now() - interval '1 minute' from crm.settings where key = 'last_tick') then return 0; end if;
  insert into crm.settings values ('last_tick', to_jsonb(now())) on conflict (key) do update set value = excluded.value;
  for w in select * from crm.workflows x where x.state = 'active' and x.archived_at is null and x.trigger ->> 'on' = 'matches' loop
    begin perform crm.scan(w, null, 0);
    exception when others then perform crm.stop_workflow(w.id, 'It no longer works: ' || sqlerrm); end;
  end loop;
  return crm.run_due(50);
end $$;

-- ---------------------------------------------------------------- reading
create function crm.r_workflows(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', w.id, 'name', w.name, 'object', w.object, 'trigger', w.trigger, 'steps', w.steps, 'again', w.again, 'state', w.state, 'why', w.why, 'created_by', w.created_by,
      'counts', (select jsonb_build_object('running', count(*) filter (where r.state = 'running'), 'done', count(*) filter (where r.state = 'done'), 'failed', count(*) filter (where r.state = 'failed')) from crm.workflow_runs r where r.workflow_id = w.id),
      'runs', case when p ->> 'id' is not null then (select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'record', crm.brief(w.object, r.record_id), 'state', r.state, 'started_at', r.started_at, 'due_at', case when r.state = 'running' then r.due_at end,
          'log', (select coalesce(jsonb_agg(jsonb_build_object('at', l.at, 'step', l.step, 'result', l.result, 'change_id', l.change_id) order by l.id), '[]') from crm.workflow_log l where l.run_id = r.id)) order by r.id desc), '[]')
        from (select * from crm.workflow_runs q where q.workflow_id = w.id order by q.id desc limit 50) r) end) order by lower(w.name)), '[]')
  from crm.workflows w where w.archived_at is null and (p ->> 'id' is null or w.id::text = lower(p ->> 'id')) $$;

create function crm.r_handoffs(p_bot uuid) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'workflow', w.name, 'message', h.message, 'record', crm.brief(h.object, h.record_id), 'at', h.created_at) order by h.created_at), '[]')
  from crm.handoffs h join crm.workflow_runs r on r.id = h.run_id join crm.workflows w on w.id = r.workflow_id
  where h.done_at is null and (h.bot_id is null or h.bot_id = p_bot) $$;

create function crm.finish_handoff(b crm.bots, p_id text, p_reply text) returns void language plpgsql set search_path = '' as $$
declare h crm.handoffs;
begin
  update crm.handoffs set done_at = now(), done_by = b.name, reply = left(p_reply, 2000) where id::text = lower(p_id) and done_at is null and (bot_id is null or bot_id = b.id) returning * into h;
  if h.id is null then raise exception 'not_found: nothing with that id is waiting for you'; end if;
  insert into crm.workflow_log (run_id, step, result) values (h.run_id, 'hand_off', b.name || ' finished' || coalesce(': ' || h.reply, ''));
end $$;
