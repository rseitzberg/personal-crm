-- One engine for every change. The app and the bots both send a list of operations to
-- crm.submit; it runs them, logs them, and decides whether they wait for the owner.

-- ---------------------------------------------------------------- small helpers
create function crm.setting(k text) returns jsonb language sql stable set search_path = '' as
$$ select value from crm.settings where key = k $$;

create function crm.tz() returns text language sql stable set search_path = '' as
$$ select crm.setting('timezone') #>> '{}' $$;

create function crm.today() returns date language sql stable set search_path = '' as
$$ select (now() at time zone crm.tz())::date $$;

create function crm.tbl(object text) returns text language plpgsql immutable set search_path = '' as $$
begin
  return case object when 'contact' then 'contacts' when 'company' then 'companies'
    when 'deal' then 'deals' when 'task' then 'tasks' end;
end $$;

create function crm.phone_key(p text) returns text language sql immutable set search_path = '' as $$
  select nullif(case when length(d) = 11 and left(d, 1) = '1' then substr(d, 2) else d end, '')
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') d) x $$;

create function crm.phone_keys(p text[]) returns text[] language sql immutable set search_path = '' as
$$ select coalesce(array_agg(crm.phone_key(x)), '{}') from unnest(p) x $$;

-- Looking for a match must stay quick with thousands of contacts.
create index on crm.contacts using gin (more_emails) with (fastupdate = off); -- or each lookup reads the whole waiting list
create index on crm.contacts (crm.phone_key(phone));
create index on crm.contacts using gin (crm.phone_keys(more_phones)) with (fastupdate = off);
create index on crm.contacts (lower(first_name), lower(last_name));
create index on crm.companies (crm.phone_key(phone));
create index on crm.companies (lower(name));

create function crm.clean_domain(p text) returns text language sql immutable set search_path = '' as $$
  select nullif(regexp_replace(regexp_replace(regexp_replace(lower(btrim(p)), '^[a-z]+://', ''), '[/?#:].*$', ''), '^www\.', ''), '') $$;

create function crm.is_uuid(p text) returns boolean language sql immutable set search_path = '' as
$$ select coalesce(p ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', false) $$;

create function crm.actor() returns text language sql stable set search_path = '' as
$$ select coalesce(nullif(current_setting('crm.actor', true), ''), 'system') $$;
create function crm.actor_kind() returns text language sql stable set search_path = '' as
$$ select coalesce(nullif(current_setting('crm.actor_kind', true), ''), 'system') $$;

-- Follows merges, and raises if the record is not there.
create function crm.live_id(object text, p text) returns uuid language plpgsql stable set search_path = '' as $$
declare v uuid; m uuid; n int := 0;
begin
  if crm.tbl(object) is null then raise exception 'unknown_object: % (use contact, company, deal or task)', object; end if;
  if not crm.is_uuid(p) then raise exception 'bad_id: % is not an id', coalesce(p, 'null'); end if;
  v := p::uuid;
  loop
    execute format('select merged_into from crm.%I where id = $1', crm.tbl(object)) into m using v;
    exit when m is null or n > 20;
    v := m; n := n + 1;
  end loop;
  execute format('select id from crm.%I where id = $1', crm.tbl(object)) into m using v;
  if m is null then raise exception 'not_found: no % with id %', object, p; end if;
  return v;
end $$;

create function crm.title_of(object text, p uuid) returns text language plpgsql stable set search_path = '' as $$
declare r text;
begin
  case object
    when 'contact' then select coalesce(nullif(concat_ws(' ', first_name, last_name), ''), email, phone) into r from crm.contacts where id = p;
    when 'company' then select name into r from crm.companies where id = p;
    when 'deal' then select name into r from crm.deals where id = p;
    when 'task' then select title into r from crm.tasks where id = p;
    else null;
  end case;
  return r;
end $$;

-- ---------------------------------------------------------------- checking one value against its field
create function crm.check_value(f crm.fields, v jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare t text := btrim(v #>> '{}'); hit text;
begin
  if v is null or jsonb_typeof(v) = 'null' or (jsonb_typeof(v) = 'string' and t = '') then return 'null'::jsonb; end if;
  if f.type <> 'list' and jsonb_typeof(v) in ('array', 'object') then
    raise exception 'bad_value: % takes a single value', f.key;
  end if;
  case f.type
    when 'number', 'currency' then
      return to_jsonb(regexp_replace(t, '[$,\s]', '', 'g')::numeric);
    when 'date' then return to_jsonb(t::date);
    when 'datetime' then
      -- without an offset, a time means the owner's own time zone
      if t ~ '(Z|[+-]\d\d(:?\d\d)?)$' and t ~ '\d:\d' then return to_jsonb(t::timestamptz); end if;
      return to_jsonb(t::timestamp at time zone crm.tz());
    when 'boolean' then return to_jsonb(t::boolean);
    when 'email' then
      t := lower(t);
      if t !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'x'; end if;
      return to_jsonb(t);
    when 'enum' then
      select o ->> 'value' into hit from jsonb_array_elements(f.options) o
        where lower(o ->> 'value') = lower(t) or lower(o ->> 'label') = lower(t) limit 1;
      if hit is null then
        raise exception 'bad_value: % must be one of: %', f.key,
          (select string_agg(o ->> 'value', ', ') from jsonb_array_elements(f.options) o);
      end if;
      return to_jsonb(hit);
    when 'list' then
      if jsonb_typeof(v) <> 'array' then v := jsonb_build_array(v); end if;
      return coalesce((select jsonb_agg(distinct case when f.key = 'more_emails' then lower(btrim(x)) else btrim(x) end)
        from jsonb_array_elements_text(v) x where btrim(x) <> ''), '[]'::jsonb);
    else
      if length(t) > 20000 then raise exception 'bad_value: % is too long', f.key; end if;
      if f.key = 'domain' then return to_jsonb(crm.clean_domain(t)); end if;
      return to_jsonb(t);
  end case;
exception when others then
  if sqlerrm like 'bad_value%' then raise; end if;
  raise exception 'bad_value: "%" does not fit % (%)', left(t, 60), f.key, f.type;
end $$;

-- "$name" points at a record made earlier in the same change.
create function crm.ref(refs jsonb, p text) returns text language plpgsql immutable set search_path = '' as $$
begin
  if p like '$%' then
    if refs ->> substr(p, 2) is null then raise exception 'unknown_ref: % was not made earlier in this change', p; end if;
    return refs ->> substr(p, 2);
  end if;
  return p;
end $$;

-- Splits what was sent into real columns and custom values, checked.
create function crm.clean_values(object text, vals jsonb, refs jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare k text; v jsonb; f crm.fields; std jsonb := '{}'; cus jsonb := '{}'; o text;
begin
  if vals is null or jsonb_typeof(vals) <> 'object' then raise exception 'bad_values: values must be an object of field: value'; end if;
  for k, v in select * from jsonb_each(vals) loop
    select * into f from crm.fields x where x.object = clean_values.object and x.key = k and x.archived_at is null;
    if f.id is null then
      raise exception 'unknown_field: % has no field "%". Create it first with create_field, or read schema for the list', object, k;
    end if;
    if f.read_only and not (crm.actor_kind() = 'system') then raise exception 'read_only: % is set by the CRM', k; end if;
    if f.type in ('record', 'pipeline', 'stage', 'user') and jsonb_typeof(v) = 'string' then
      v := to_jsonb(crm.ref(refs, v #>> '{}'));
      if f.type = 'record' then
        o := replace(k, '_id', '');
        v := to_jsonb(crm.live_id(o, v #>> '{}'));
      elsif f.type = 'user' and v #>> '{}' = 'me' then
        v := to_jsonb((select user_id from crm.owners order by created_at limit 1));
      elsif v #>> '{}' <> '' and not crm.is_uuid(v #>> '{}') then
        -- pipelines and stages may be given by name; stages are resolved with their pipeline later
        if f.type = 'pipeline' then
          v := to_jsonb((select id from crm.pipelines where lower(name) = lower(v #>> '{}') and archived_at is null limit 1));
          if v is null then raise exception 'not_found: no pipeline "%"', vals ->> k; end if;
        elsif f.type = 'user' then raise exception 'bad_value: % must be "me" or a user id', k;
        end if;
      end if;
      if v is null then v := 'null'; end if;
    end if;
    v := crm.check_value(f, v);
    if f.standard then std := std || jsonb_build_object(k, v); else cus := cus || jsonb_build_object(k, v); end if;
  end loop;
  return jsonb_build_object('std', std, 'custom', cus);
end $$;

-- ---------------------------------------------------------------- row triggers: history, undo data, timeline
create function crm.add_activity(p_kind text, p_title text, p_body text, p_data jsonb, p_on jsonb, p_at timestamptz default null)
returns uuid language plpgsql set search_path = '' as $$
declare a uuid; x jsonb; imp text := nullif(current_setting('crm.import_id', true), '');
begin
  -- marked, so that a large import does not bury the activity feed
  if imp is not null then p_data := coalesce(p_data, '{}') || jsonb_build_object('import', imp); end if;
  insert into crm.activities (kind, title, body, data, at, actor_kind, actor, change_id)
  values (p_kind, p_title, p_body, coalesce(p_data, '{}'), coalesce(p_at, now()), crm.actor_kind(), crm.actor(),
          nullif(current_setting('crm.change_id', true), '')::uuid)
  returning id into a;
  for x in select * from jsonb_array_elements(p_on) loop
    if x ->> 'id' is not null then
      insert into crm.activity_links (activity_id, object, object_id) values (a, x ->> 'object', (x ->> 'id')::uuid)
      on conflict do nothing;
    end if;
  end loop;
  return a;
end $$;

create function crm.task_ends(t crm.tasks) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_array(jsonb_build_object('object', 'task', 'id', t.id), jsonb_build_object('object', 'contact', 'id', t.contact_id),
    jsonb_build_object('object', 'company', 'id', t.company_id), jsonb_build_object('object', 'deal', 'id', t.deal_id)) $$;

create function crm.log_row() returns trigger language plpgsql set search_path = '' as $$
declare c uuid := nullif(current_setting('crm.change_id', true), '')::uuid;
  b jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  a jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
begin
  if tg_op = 'UPDATE' and a - 'updated_at' = b - 'updated_at' then return null; end if;
  if c is not null then
    insert into crm.change_rows (change_id, tbl, row_id, before, after)
    values (c, tg_table_name, (coalesce(a, b) ->> 'id')::uuid, b, a);
  end if;
  return null;
end $$;

create function crm.stamp() returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- A deal's stage decides its status, and must belong to its pipeline.
create function crm.deal_stage() returns trigger language plpgsql set search_path = '' as $$
declare s crm.stages;
begin
  select * into s from crm.stages where id = new.stage_id;
  if s.pipeline_id is distinct from new.pipeline_id then raise exception 'bad_stage: that stage belongs to another pipeline'; end if;
  new.status := s.kind;
  if tg_op = 'INSERT' or new.stage_id <> old.stage_id then
    new.stage_since := now();
    new.closed_at := case when s.kind = 'open' then null else now() end;
  end if;
  return new;
end $$;
create trigger deal_stage before insert or update of stage_id, pipeline_id on crm.deals for each row execute function crm.deal_stage();

create function crm.task_state() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.status = 'completed' and new.completed_at is null then new.completed_at := now(); end if;
  if new.status <> 'completed' then new.completed_at := null; end if;
  if new.status = 'snoozed' and new.snoozed_until is null then raise exception 'bad_value: a snoozed task needs snoozed_until'; end if;
  if new.status <> 'snoozed' then new.snoozed_until := null; end if;
  return new;
end $$;
create trigger task_state before insert or update on crm.tasks for each row execute function crm.task_state();

create function crm.tell_timeline() returns trigger language plpgsql set search_path = '' as $$
declare obj text := tg_argv[0]; a jsonb := to_jsonb(new); b jsonb; ch jsonb; ends jsonb; bs text; s text;
begin
  ends := jsonb_build_array(jsonb_build_object('object', obj, 'id', new.id));
  if tg_op = 'INSERT' then
    if obj = 'task' then
      perform crm.add_activity('task_created', crm.title_of(obj, new.id), null, '{}', crm.task_ends(new));
    else
      perform crm.add_activity('created', crm.title_of(obj, new.id), null, jsonb_build_object('object', obj), ends);
    end if;
    return null;
  end if;
  b := to_jsonb(old);
  if new.archived_at is distinct from old.archived_at then
    if new.merged_into is null and old.merged_into is null then
      perform crm.add_activity(case when new.archived_at is null then 'restored' else 'archived' end,
        crm.title_of(obj, new.id), null, jsonb_build_object('object', obj), ends);
    end if;
    return null;
  end if;
  if obj = 'deal' and a -> 'stage_id' <> b -> 'stage_id' then
    select name into s from crm.stages where id = (a ->> 'stage_id')::uuid;
    select name into bs from crm.stages where id = (b ->> 'stage_id')::uuid;
    perform crm.add_activity('stage_changed', crm.title_of(obj, new.id), null, jsonb_build_object('from', bs, 'to', s), ends);
  end if;
  if obj = 'task' and a ->> 'status' = 'completed' and b ->> 'status' <> 'completed' then
    perform crm.add_activity('task_completed', crm.title_of(obj, new.id), null,
      jsonb_strip_nulls(jsonb_build_object('outcome', a -> 'outcome', 'next_step', a -> 'next_step', 'task_type', a -> 'task_type')), crm.task_ends(new));
  end if;
  -- everything else that changed, custom fields included
  a := (a - 'custom') || (a -> 'custom'); b := (b - 'custom') || (b -> 'custom');
  select jsonb_agg(jsonb_build_object('field', f.key, 'label', f.label, 'from', b -> f.key, 'to', a -> f.key) order by f.position)
    into ch from crm.fields f
    where f.object = obj and coalesce(a -> f.key, 'null') is distinct from coalesce(b -> f.key, 'null')
      and f.key not in ('stage_id', 'status', 'snoozed_until');
  if ch is not null then
    perform crm.add_activity('updated', crm.title_of(obj, new.id), null, jsonb_build_object('changes', ch), ends);
  end if;
  return null;
end $$;

create function crm.link_timeline() returns trigger language plpgsql set search_path = '' as $$
declare l crm.links := coalesce(new, old); ends jsonb;
begin
  if coalesce(current_setting('crm.quiet_links', true), '') = 'on' then return null; end if;
  if tg_op = 'UPDATE' then return null; end if;
  select jsonb_agg(x) into ends from (values
    (jsonb_build_object('object', 'contact', 'id', l.contact_id, 'title', crm.title_of('contact', l.contact_id))),
    (jsonb_build_object('object', 'company', 'id', l.company_id, 'title', crm.title_of('company', l.company_id))),
    (jsonb_build_object('object', 'deal', 'id', l.deal_id, 'title', crm.title_of('deal', l.deal_id)))) v(x) where x ->> 'id' is not null;
  perform crm.add_activity(case tg_op when 'INSERT' then 'linked' else 'unlinked' end, null, null, jsonb_build_object('ends', ends), ends);
  return null;
end $$;

do $$ declare o text; t text; begin
  foreach o in array array['contact', 'company', 'deal', 'task'] loop
    t := crm.tbl(o);
    execute format('create trigger a_stamp before update on crm.%I for each row execute function crm.stamp()', t);
    execute format('create trigger b_tell after insert or update on crm.%I for each row execute function crm.tell_timeline(%L)', t, o);
  end loop;
  foreach t in array array['contacts','companies','deals','tasks','links','fields','pipelines','stages','activities','activity_links','segments','segment_members','workflows','templates','emails','email_people','booking_pages'] loop
    execute format('create trigger a_log after insert or update or delete on crm.%I for each row execute function crm.log_row()', t);
  end loop;
end $$;
create trigger b_tell after insert or delete on crm.links for each row execute function crm.link_timeline();

-- ---------------------------------------------------------------- writing a record
create function crm.save(object text, p_id uuid, vals jsonb, refs jsonb, protect boolean default false) returns uuid
language plpgsql set search_path = '' as $$
declare c jsonb := crm.clean_values(object, vals, refs); std jsonb := c -> 'std'; cus jsonb := c -> 'custom'; cols text; rid uuid; cur jsonb;
  t text := crm.tbl(object); pid uuid; sid text;
begin
  if p_id is not null then
    execute format('select to_jsonb(r) from crm.%I r where id = $1 and archived_at is null for update', t) into cur using p_id;
    if cur is null then raise exception 'not_found: that % is archived', object; end if;
    if protect then
      -- keep what is already there; only fill gaps
      std := coalesce((select jsonb_object_agg(key, value) from jsonb_each(std) where coalesce(cur -> key, 'null') in ('null', '[]')), '{}');
      cus := coalesce((select jsonb_object_agg(key, value) from jsonb_each(cus) where coalesce(cur -> 'custom' -> key, 'null') = 'null'), '{}');
    end if;
  end if;

  if object = 'deal' and (p_id is null or std ?| array['pipeline_id', 'stage_id']) then
    pid := coalesce((std ->> 'pipeline_id')::uuid, (cur ->> 'pipeline_id')::uuid);
    sid := std ->> 'stage_id';
    if sid is not null and not crm.is_uuid(sid) then
      select s.id::text, s.pipeline_id into sid, pid from crm.stages s join crm.pipelines p on p.id = s.pipeline_id
        where lower(s.name) = lower(std ->> 'stage_id') and s.archived_at is null and p.archived_at is null
          and (pid is null or s.pipeline_id = pid) order by p.position limit 1;
      if sid is null then raise exception 'not_found: no stage "%" in that pipeline', std ->> 'stage_id'; end if;
    elsif sid is not null and not std ? 'pipeline_id' then
      select s.pipeline_id into pid from crm.stages s where s.id = sid::uuid;
    end if;
    if pid is null then select id into pid from crm.pipelines where archived_at is null order by position, created_at limit 1; end if;
    if sid is null then
      select id::text into sid from crm.stages where pipeline_id = pid and archived_at is null order by position limit 1;
    end if;
    if sid is null then raise exception 'bad_stage: that pipeline has no stages'; end if;
    std := std || jsonb_build_object('pipeline_id', pid, 'stage_id', sid);
  end if;
  if object = 'company' and not std ? 'domain' and std ->> 'website' is not null and (cur is null or cur ->> 'domain' is null) then
    std := std || jsonb_build_object('domain', crm.clean_domain(std ->> 'website'));
  end if;

  if p_id is null then
    -- leave empty values out, so column defaults apply
    std := jsonb_strip_nulls(std);
    std := std || jsonb_build_object('created_by', crm.actor(), 'custom', jsonb_strip_nulls(cus));
    if object = 'task' then
      std := jsonb_build_object('assigned_to', (select user_id from crm.owners order by created_at limit 1)) || std;
      if crm.actor_kind() = 'bot' then std := std || jsonb_build_object('source_agent', crm.actor()); end if;
    elsif object = 'deal' and not std ? 'currency' then std := std || jsonb_build_object('currency', crm.setting('currency'));
    end if;
    select string_agg(format('%I', k), ', ') into cols from jsonb_object_keys(std) k;
    execute format('insert into crm.%1$I (%2$s) select %2$s from jsonb_populate_record(null::crm.%1$I, $1) returning id', t, cols) into rid using std;
    return rid;
  end if;
  if cus <> '{}' then std := std || jsonb_build_object('custom', jsonb_strip_nulls((cur -> 'custom') || cus)); end if;
  if std = '{}' then return p_id; end if;
  -- list and required columns cannot be null
  std := (select jsonb_object_agg(key, case when value = 'null' and key in ('more_emails', 'more_phones') then '[]' else value end) from jsonb_each(std));
  select string_agg(format('%I', k), ', ') into cols from jsonb_object_keys(std) k;
  execute format('update crm.%1$I set (%2$s) = (select %2$s from jsonb_populate_record(null::crm.%1$I, $1)) where id = $2',
    t, cols) using std, p_id;
  return p_id;
end $$;

-- Who a new record might already be. Exact matches only; the caller decides what to do.
-- One lookup per index, so that this stays quick with thousands of records.
-- An import calls these thousands of times while the tables grow under it, when the planner's row counts are out of date.
-- So: always by index, and the ids first. Otherwise one import can take minutes.
create function crm.matches(object text, vals jsonb) returns table (id uuid, title text, why text) language plpgsql stable set search_path = '' set enable_seqscan = off as $$
declare em text := lower(btrim(vals ->> 'email')); ph text := crm.phone_key(vals ->> 'phone'); dom text;
  fn text := lower(btrim(vals ->> 'first_name')); ln text := lower(btrim(vals ->> 'last_name')); found_ uuid[];
begin
  if object = 'contact' then
    found_ := array(
      select x.id from crm.contacts x where x.email = em
      union select x.id from crm.contacts x where x.more_emails @> array[em] and em is not null
      union select x.id from crm.contacts x where crm.phone_key(x.phone) = ph and length(ph) >= 7
      union select x.id from crm.contacts x where crm.phone_keys(x.more_phones) @> array[ph] and length(ph) >= 7
      union select x.id from crm.contacts x where lower(x.first_name) = fn and lower(x.last_name) = ln);
    return query select c.id, crm.title_of('contact', c.id),
        case when em is not null and (c.email = em or c.more_emails @> array[em]) then 'email'
             when ph is not null and (crm.phone_key(c.phone) = ph or crm.phone_keys(c.more_phones) @> array[ph]) then 'phone'
             else 'name' end
      from crm.contacts c where c.archived_at is null and c.id = any (found_) limit 20;
  elsif object = 'company' then
    dom := coalesce(crm.clean_domain(vals ->> 'domain'), crm.clean_domain(vals ->> 'website'));
    found_ := array(
      select x.id from crm.companies x where x.domain = dom and x.archived_at is null
      union select x.id from crm.companies x where crm.phone_key(x.phone) = ph and length(ph) >= 7
      union select x.id from crm.companies x where lower(x.name) = lower(btrim(vals ->> 'name')));
    return query select c.id, c.name, case when dom is not null and c.domain = dom then 'domain'
             when ph is not null and crm.phone_key(c.phone) = ph then 'phone' else 'name' end
      from crm.companies c where c.archived_at is null and c.id = any (found_) limit 20;
  end if;
end $$;

-- The one record an upsert should update, or null to create. Never guesses between two.
create function crm.find_match(object text, vals jsonb) returns uuid language plpgsql stable set search_path = '' set enable_seqscan = off as $$
declare ids uuid[]; w text; fn text := lower(btrim(vals ->> 'first_name')); ln text := lower(btrim(vals ->> 'last_name'));
  no_domain boolean := coalesce(crm.clean_domain(vals ->> 'domain'), crm.clean_domain(vals ->> 'website')) is null;
begin
  if object = 'contact' then
    -- a shared address or phone with a different name is a different person
    select m.why, array_agg(m.id) into w, ids from crm.matches(object, vals) m join crm.contacts c on c.id = m.id
      where m.why in ('email', 'phone') and (fn is null or c.first_name is null or lower(c.first_name) = fn)
        and (ln is null or c.last_name is null or lower(c.last_name) = ln)
      group by m.why order by m.why limit 1;
  elsif object = 'company' then
    -- companies that share a phone or a name but have different domains are different companies
    select m.why, array_agg(m.id) into w, ids from crm.matches(object, vals) m join crm.companies c on c.id = m.id
      where m.why = 'domain' or c.domain is null or no_domain
      group by m.why order by array_position(array['domain', 'phone', 'name'], m.why) limit 1;
  end if;
  if cardinality(ids) > 1 then
    raise exception 'ambiguous_match: % records share this %. Give the id of the one you mean: %', cardinality(ids), w, array_to_string(ids, ', ');
  end if;
  return ids[1];
end $$;

create function crm.set_link(a_obj text, a_id uuid, b_obj text, b_id uuid, prim boolean) returns uuid language plpgsql set search_path = '' as $$
declare c uuid; o uuid; d uuid; lid uuid;
begin
  c := case 'contact' when a_obj then a_id when b_obj then b_id end;
  o := case 'company' when a_obj then a_id when b_obj then b_id end;
  d := case 'deal' when a_obj then a_id when b_obj then b_id end;
  if num_nonnulls(c, o, d) <> 2 then raise exception 'bad_link: link a contact, company or deal to one of a different kind'; end if;
  select id into lid from crm.links where (contact_id = c or deal_id = d) and contact_id is not distinct from c and company_id is not distinct from o and deal_id is not distinct from d;
  -- the first company of a contact, and the first company or contact of a deal, is its primary one
  if prim is null and lid is null then
    prim := not exists (select 1 from crm.links where (contact_id = c or deal_id = d) and is_primary and
      case when d is null then contact_id = c and company_id is not null
           else deal_id = d and (company_id is not null) = (o is not null) end);
  end if;
  if prim then
    update crm.links set is_primary = false where (contact_id = c or deal_id = d) and is_primary and id is distinct from lid and
      case when d is null then contact_id = c and company_id is not null
           else deal_id = d and (company_id is not null) = (o is not null) end;
  end if;
  if lid is null then
    insert into crm.links (contact_id, company_id, deal_id, is_primary) values (c, o, d, coalesce(prim, false)) returning id into lid;
  elsif prim is not null then
    update crm.links set is_primary = prim where id = lid;
  end if;
  return lid;
end $$;

create function crm.merge(object text, keep uuid, lose uuid) returns void language plpgsql set search_path = '' as $$
declare k jsonb; l jsonb; fill jsonb; r record; col text := object || '_id'; other text; t text := crm.tbl(object);
begin
  if object not in ('contact', 'company') then raise exception 'bad_merge: only contacts and companies can be merged'; end if;
  if keep = lose then raise exception 'bad_merge: pick two different records'; end if;
  execute format('select to_jsonb(r) from crm.%I r where id = $1 and archived_at is null for update', t) into k using keep;
  execute format('select to_jsonb(r) from crm.%I r where id = $1 and archived_at is null for update', t) into l using lose;
  if k is null or l is null then raise exception 'not_found: both records must exist and not be archived'; end if;
  -- the kept record wins; the other one fills its gaps
  select coalesce(jsonb_object_agg(f.key, case when f.standard then l -> f.key else l -> 'custom' -> f.key end), '{}') into fill
    from crm.fields f where f.object = merge.object and f.archived_at is null and f.type not in ('list')
      and coalesce(case when f.standard then k -> f.key else k -> 'custom' -> f.key end, 'null') = 'null'
      and coalesce(case when f.standard then l -> f.key else l -> 'custom' -> f.key end, 'null') <> 'null';
  if object = 'contact' then
    fill := fill || jsonb_build_object(
      'more_emails', (select coalesce(jsonb_agg(distinct x), '[]') from (select l ->> 'email' x union select jsonb_array_elements_text(k -> 'more_emails')
          union select jsonb_array_elements_text(l -> 'more_emails')) q where x is not null and x is distinct from coalesce(k ->> 'email', l ->> 'email')),
      'more_phones', (select coalesce(jsonb_agg(distinct x), '[]') from (select l ->> 'phone' x union select jsonb_array_elements_text(k -> 'more_phones')
          union select jsonb_array_elements_text(l -> 'more_phones')) q where x is not null
          and crm.phone_key(x) is distinct from crm.phone_key(coalesce(k ->> 'phone', l ->> 'phone'))));
  end if;
  -- archive the losing record first, so a unique domain can move over
  execute format('update crm.%I set archived_at = now(), merged_into = $1 where id = $2', t) using keep, lose;
  if fill <> '{}' then perform crm.save(object, keep, fill, '{}'); end if;

  perform set_config('crm.quiet_links', 'on', true);
  for r in execute format('select * from crm.links where %I = $1', col) using lose loop
    other := case when r.contact_id is not null and object <> 'contact' then 'contact'
                  when r.company_id is not null and object <> 'company' then 'company' else 'deal' end;
    delete from crm.links where id = r.id;
    perform crm.set_link(object, keep, other, case other when 'contact' then r.contact_id when 'company' then r.company_id else r.deal_id end, null);
  end loop;
  perform set_config('crm.quiet_links', 'off', true);
  execute format('update crm.tasks set %1$I = $1 where %1$I = $2', col) using keep, lose;
  insert into crm.segment_members (segment_id, record_id) select segment_id, keep from crm.segment_members where record_id = lose on conflict do nothing;
  insert into crm.activity_links (activity_id, object, object_id)
    select activity_id, merge.object, keep from crm.activity_links al where al.object = merge.object and al.object_id = lose
    on conflict do nothing;
  perform crm.add_activity('merged', crm.title_of(object, keep), null,
    jsonb_build_object('object', object, 'from', crm.title_of(object, lose), 'from_id', lose), jsonb_build_array(jsonb_build_object('object', object, 'id', keep)));
end $$;

-- ---------------------------------------------------------------- operations
create function crm.clean_options(o jsonb) returns jsonb language plpgsql immutable set search_path = '' as $$
declare r jsonb;
begin
  if o is null or jsonb_typeof(o) <> 'array' or jsonb_array_length(o) = 0 then raise exception 'bad_options: a dropdown needs a list of options'; end if;
  select jsonb_agg(case when jsonb_typeof(x) = 'object'
      then jsonb_build_object('value', x ->> 'value', 'label', coalesce(x ->> 'label', x ->> 'value'))
      else jsonb_build_object('value', btrim(regexp_replace(lower(x #>> '{}'), '[^a-z0-9]+', '_', 'g'), '_'), 'label', btrim(x #>> '{}')) end) into r
    from jsonb_array_elements(o) x;
  if exists (select 1 from jsonb_array_elements(r) x where coalesce(x ->> 'value', '') = '')
     or (select count(distinct x ->> 'value') from jsonb_array_elements(r) x) <> jsonb_array_length(r) then
    raise exception 'bad_options: every option needs its own name';
  end if;
  return r;
end $$;

-- What kind of change an operation is. Classes listed in the approval setting can save right away for bots.
create function crm.op_class(op jsonb) returns text language sql immutable set search_path = '' as $$
  select case
    when op ->> 'op' in ('create', 'update', 'upsert') then case when op ->> 'object' = 'task' then 'tasks' else 'details' end
    when op ->> 'op' = 'restore' then 'details'
    when op ->> 'op' = 'log' then 'notes'
    when op ->> 'op' = 'complete_task' then 'tasks'
    when op ->> 'op' = 'link' then 'links'
    when op ->> 'op' = 'unlink' then 'links'
    when op ->> 'op' in ('create_field', 'update_field', 'create_pipeline', 'update_pipeline', 'create_stage', 'update_stage',
      'create_segment', 'update_segment', 'segment_add', 'segment_remove', 'create_workflow', 'update_workflow', 'pause_workflow',
      'create_template', 'update_template', 'create_email', 'update_email', 'create_booking_page', 'update_booking_page', 'close_booking_page') then 'structure'
    when op ->> 'op' = 'open_booking_page' then 'public'
    when op ->> 'op' = 'mark_sent' then 'notes'
    when op ->> 'op' = 'approve_email' then 'send'
    when op ->> 'op' = 'start_workflow' then 'automation'
    when op ->> 'op' = 'merge' then 'merge'
    when op ->> 'op' in ('archive', 'archive_field', 'archive_stage', 'archive_pipeline', 'archive_segment', 'archive_workflow', 'archive_template', 'archive_email', 'archive_booking_page', 'retract') then 'delete'
  end $$;

-- An import does several kinds of thing at once.
create function crm.op_classes(op jsonb) returns text[] language sql immutable set search_path = '' as $$
  select case when op ->> 'op' = 'import' then array['details', 'links', 'notes'] || case when op ->> 'segment' is not null then array['structure'] else '{}' end
    when crm.op_class(op) is not null then array[crm.op_class(op)] end $$;

create function crm.run_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare kind text := op ->> 'op'; obj text := op ->> 'object'; rid uuid; made boolean; x jsonb; s jsonb; n int; pid uuid; f crm.fields; vals jsonb := op -> 'values';
  dup jsonb; ends jsonb; fkey text; t text;
begin
  if kind in ('create', 'update', 'upsert', 'archive', 'restore', 'merge') and crm.tbl(obj) is null then
    raise exception 'unknown_object: % (use contact, company, deal or task)', coalesce(obj, 'none');
  end if;
  case kind
  when 'create' then
    if obj in ('contact', 'company') then
      select jsonb_agg(jsonb_build_object('id', m.id, 'title', m.title, 'same', m.why)) into dup from crm.matches(obj, vals) m;
    end if;
    rid := crm.save(obj, null, vals, refs);
    return jsonb_strip_nulls(jsonb_build_object('object', obj, 'id', rid, 'created', true, 'possible_duplicates', dup));

  when 'update' then
    rid := crm.save(obj, crm.live_id(obj, crm.ref(refs, op ->> 'id')), vals, refs, coalesce((op ->> 'keep_existing')::boolean, false));
    return jsonb_build_object('object', obj, 'id', rid, 'created', false);

  when 'upsert' then
    rid := crm.find_match(obj, vals); made := rid is null;
    if made then
      select jsonb_agg(jsonb_build_object('id', m.id, 'title', m.title, 'same', m.why)) into dup from crm.matches(obj, vals) m;
    end if;
    rid := crm.save(obj, rid, vals, refs, coalesce((op ->> 'keep_existing')::boolean, false));
    return jsonb_strip_nulls(jsonb_build_object('object', obj, 'id', rid, 'created', made, 'possible_duplicates', dup));

  when 'archive' then
    rid := crm.live_id(obj, crm.ref(refs, op ->> 'id'));
    execute format('update crm.%I set archived_at = now() where id = $1 and archived_at is null', crm.tbl(obj)) using rid;
    return jsonb_build_object('object', obj, 'id', rid);

  when 'restore' then
    rid := crm.live_id(obj, op ->> 'id');
    execute format('update crm.%I set archived_at = null where id = $1', crm.tbl(obj)) using rid;
    return jsonb_build_object('object', obj, 'id', rid);

  when 'merge' then
    perform crm.merge(obj, crm.live_id(obj, op ->> 'keep'), crm.live_id(obj, op ->> 'lose'));
    return jsonb_build_object('object', obj, 'id', op ->> 'keep');

  when 'link', 'unlink' then
    x := op -> 'a'; s := op -> 'b';
    rid := crm.live_id(x ->> 'object', crm.ref(refs, x ->> 'id')); pid := crm.live_id(s ->> 'object', crm.ref(refs, s ->> 'id'));
    if kind = 'link' then
      return jsonb_build_object('link', crm.set_link(x ->> 'object', rid, s ->> 'object', pid, (op ->> 'primary')::boolean));
    end if;
    if x ->> 'object' = s ->> 'object' then raise exception 'bad_link: those are the same kind of record'; end if;
    execute format('delete from crm.links where %I = $1 and %I = $2', (x ->> 'object') || '_id', (s ->> 'object') || '_id') using rid, pid;
    get diagnostics n = row_count;
    if n = 0 then raise exception 'not_found: those records are not linked'; end if;
    return jsonb_build_object('unlinked', true);

  when 'log' then
    t := coalesce(op ->> 'kind', 'note');
    if t not in ('note', 'call', 'email', 'meeting') then raise exception 'bad_value: kind must be note, call, email or meeting'; end if;
    if coalesce(btrim(op ->> 'text'), '') = '' and (t = 'note' or op ->> 'outcome' is null) then raise exception 'bad_value: a % needs text', t; end if;
    if length(op ->> 'text') > 50000 then raise exception 'bad_value: text is too long'; end if;
    if coalesce(jsonb_array_length(op -> 'on'), 0) = 0 then raise exception 'bad_value: say which records it is about, in "on"'; end if;
    select jsonb_agg(jsonb_build_object('object', e ->> 'object', 'id', crm.live_id(e ->> 'object', crm.ref(refs, e ->> 'id')))) into ends
      from jsonb_array_elements(op -> 'on') e;
    rid := crm.add_activity(t, op ->> 'title', op ->> 'text',
      jsonb_strip_nulls(jsonb_build_object('outcome', op -> 'outcome', 'minutes', op -> 'minutes', 'source_url', op -> 'source_url', 'direction', op -> 'direction')),
      ends, (op ->> 'at')::timestamptz);
    return jsonb_build_object('activity', rid);

  when 'retract' then
    update crm.activities set retracted_at = now() where id = (op ->> 'id')::uuid and activities.kind in ('note', 'call', 'email', 'meeting') and retracted_at is null;
    get diagnostics n = row_count;
    if n = 0 then raise exception 'not_found: no such note, call, email or meeting'; end if;
    return jsonb_build_object('activity', op ->> 'id');

  when 'complete_task' then
    rid := crm.live_id('task', crm.ref(refs, op ->> 'id'));
    perform crm.save('task', rid, jsonb_build_object('status', 'completed') || jsonb_strip_nulls(jsonb_build_object(
      'outcome', op -> 'outcome', 'next_step', op -> 'next_step', 'next_date', op -> 'next_date')), refs);
    if coalesce(btrim(op ->> 'text'), '') <> '' then
      select crm.add_activity(case when tk.task_type in ('call', 'email', 'meeting') then tk.task_type else 'note' end, tk.title, op ->> 'text',
        jsonb_strip_nulls(jsonb_build_object('outcome', op -> 'outcome')), crm.task_ends(tk)) into pid from crm.tasks tk where id = rid;
    end if;
    return jsonb_build_object('object', 'task', 'id', rid);

  when 'create_field' then
    if crm.tbl(obj) is null then raise exception 'unknown_object: %', coalesce(obj, 'none'); end if;
    t := coalesce(op ->> 'type', 'text');
    if t not in ('text', 'longtext', 'number', 'currency', 'date', 'enum', 'boolean', 'email', 'phone', 'url') then
      raise exception 'bad_type: use text, longtext, number, currency, date, enum, boolean, email, phone or url'; end if;
    fkey := coalesce(op ->> 'key', btrim(left(regexp_replace(lower(op ->> 'label'), '[^a-z0-9]+', '_', 'g'), 50), '_'));
    if fkey ~ '^[0-9]' then fkey := 'f_' || fkey; end if;
    if coalesce(fkey, '') = '' then raise exception 'bad_value: a field needs a label'; end if;
    if fkey in ('id', 'custom', 'created_at', 'updated_at', 'created_by', 'archived_at', 'merged_into', 'last_activity_at', 'stage_since', 'closed_at', 'completed_at')
       then raise exception 'taken: "%" is used by the CRM', fkey; end if;
    select * into f from crm.fields q where q.object = obj and q.key = fkey;
    if f.id is not null and f.archived_at is null then raise exception 'taken: % already has a field "%"', obj, fkey; end if;
    if f.id is not null then raise exception 'taken: "%" is an archived field; bring it back with update_field and archived: false', fkey; end if;
    insert into crm.fields (object, key, label, type, options, position, created_by)
      values (obj, fkey, coalesce(op ->> 'label', fkey), t, case when t = 'enum' then crm.clean_options(op -> 'options') else '[]' end,
        (select coalesce(max(position), 0) + 1 from crm.fields q where q.object = obj), crm.actor()) returning id into rid;
    return jsonb_build_object('field', fkey, 'object', obj, 'id', rid);

  when 'update_field', 'archive_field' then
    fkey := op ->> 'key';
    select * into f from crm.fields q where q.object = obj and q.key = (op ->> 'key');
    if f.id is null then raise exception 'not_found: % has no field "%"', obj, fkey; end if;
    if kind = 'archive_field' then
      if f.standard then raise exception 'locked: built-in fields cannot be archived'; end if;
      update crm.fields set archived_at = now() where id = f.id;
      return jsonb_build_object('field', fkey, 'object', obj);
    end if;
    if op ? 'type' and op ->> 'type' <> f.type then raise exception 'locked: a field''s type cannot change; create a new field'; end if;
    if op ? 'options' then
      if f.type <> 'enum' then raise exception 'bad_options: only dropdowns have options'; end if;
      if obj in ('task', 'deal') and fkey in ('status', 'task_type', 'outcome', 'priority') then raise exception 'locked: the CRM relies on these options'; end if;
      s := crm.clean_options(op -> 'options');
      -- an option in use cannot disappear
      select o ->> 'value' into t from jsonb_array_elements(f.options) o
        where not exists (select 1 from jsonb_array_elements(s) z where z ->> 'value' = o ->> 'value') and crm.option_used(obj, f, o ->> 'value') limit 1;
      if t is not null then raise exception 'in_use: some records still have "%"; change them first', t; end if;
    end if;
    update crm.fields set label = coalesce(op ->> 'label', label), options = coalesce(s, options),
      position = coalesce((op ->> 'position')::int, position),
      archived_at = case when (op ->> 'archived')::boolean is false then null else archived_at end where id = f.id;
    return jsonb_build_object('field', fkey, 'object', obj);

  when 'create_pipeline' then
    insert into crm.pipelines (name, position) values (op ->> 'name', (select coalesce(max(position), 0) + 1 from crm.pipelines)) returning id into rid;
    n := 0;
    for x in select * from jsonb_array_elements(coalesce(op -> 'stages', '["New","In progress"]')) loop
      n := n + 1;
      insert into crm.stages (pipeline_id, name, kind, position) values (rid,
        case when jsonb_typeof(x) = 'object' then x ->> 'name' else x #>> '{}' end,
        coalesce(case when jsonb_typeof(x) = 'object' then x ->> 'kind' end,
          case when lower(x #>> '{}') in ('won', 'closed won') then 'won' when lower(x #>> '{}') in ('lost', 'closed lost') then 'lost' end, 'open'), n);
    end loop;
    if not exists (select 1 from crm.stages where pipeline_id = rid and stages.kind = 'open') then raise exception 'bad_stage: a pipeline needs an open stage'; end if;
    if not exists (select 1 from crm.stages where pipeline_id = rid and stages.kind = 'won') then
      n := n + 1; insert into crm.stages (pipeline_id, name, kind, position) values (rid, 'Won', 'won', n); end if;
    if not exists (select 1 from crm.stages where pipeline_id = rid and stages.kind = 'lost') then
      n := n + 1; insert into crm.stages (pipeline_id, name, kind, position) values (rid, 'Lost', 'lost', n); end if;
    return jsonb_build_object('pipeline', rid, 'id', rid);

  when 'update_pipeline' then
    rid := crm.ref(refs, op ->> 'id')::uuid;
    update crm.pipelines set name = coalesce(op ->> 'name', name), position = coalesce((op ->> 'position')::int, position) where id = rid;
    if not found then raise exception 'not_found: no such pipeline'; end if;
    if op ? 'stage_order' then
      update crm.stages st set position = z.ord from jsonb_array_elements_text(op -> 'stage_order') with ordinality z(sid, ord)
        where st.id = z.sid::uuid and st.pipeline_id = rid;
    end if;
    return jsonb_build_object('pipeline', rid, 'id', rid);

  when 'archive_pipeline' then
    rid := (op ->> 'id')::uuid;
    if exists (select 1 from crm.deals where pipeline_id = rid and archived_at is null) then raise exception 'in_use: move or archive its deals first'; end if;
    if (select count(*) from crm.pipelines where archived_at is null) < 2 then raise exception 'locked: keep at least one pipeline'; end if;
    update crm.pipelines set archived_at = now() where id = rid;
    return jsonb_build_object('pipeline', rid);

  when 'create_stage' then
    pid := crm.ref(refs, op ->> 'pipeline_id')::uuid;
    n := coalesce((op ->> 'position')::int,
      (select coalesce(max(position), 0) + 1 from crm.stages where pipeline_id = pid and stages.kind = 'open' and archived_at is null));
    update crm.stages set position = position + 1 where pipeline_id = pid and position >= n;
    insert into crm.stages (pipeline_id, name, kind, position) values (pid, op ->> 'name', coalesce(op ->> 'kind', 'open'), n) returning id into rid;
    return jsonb_build_object('stage', rid, 'id', rid);

  when 'update_stage' then
    rid := crm.ref(refs, op ->> 'id')::uuid;
    update crm.stages set name = coalesce(op ->> 'name', name), position = coalesce((op ->> 'position')::int, position) where id = rid;
    if not found then raise exception 'not_found: no such stage'; end if;
    return jsonb_build_object('stage', rid);

  when 'archive_stage' then
    rid := (op ->> 'id')::uuid;
    if exists (select 1 from crm.deals where stage_id = rid and archived_at is null) then raise exception 'in_use: move its deals to another stage first'; end if;
    select pipeline_id into pid from crm.stages where id = rid;
    if (select count(*) from crm.stages a join crm.stages b using (pipeline_id, kind) where a.id = rid and b.archived_at is null) < 2 then
      raise exception 'locked: a pipeline needs at least one open, one won and one lost stage'; end if;
    update crm.stages set archived_at = now() where id = rid;
    return jsonb_build_object('stage', rid);

  when 'import' then return crm.run_import(op);
  when 'create_segment', 'update_segment', 'archive_segment', 'segment_add', 'segment_remove' then return crm.segment_op(op, refs);
  when 'create_workflow', 'update_workflow', 'start_workflow', 'pause_workflow', 'archive_workflow' then return crm.workflow_op(op, refs);
  when 'create_template', 'update_template', 'archive_template', 'create_email', 'update_email', 'approve_email', 'mark_sent', 'archive_email' then return crm.email_op(op, refs);
  when 'create_booking_page', 'update_booking_page', 'open_booking_page', 'close_booking_page', 'archive_booking_page' then return crm.page_op(op, refs);
  else
    raise exception 'unknown_op: %', coalesce(kind, 'none');
  end case;
end $$;

create function crm.option_used(obj text, f crm.fields, v text) returns boolean language plpgsql stable set search_path = '' as $$
declare r boolean;
begin
  execute format('select exists (select 1 from crm.%I where archived_at is null and %s = $1)', crm.tbl(obj),
    case when f.standard then format('%I', f.key) else format('custom ->> %L', f.key) end) into r using v;
  return r;
end $$;

-- ---------------------------------------------------------------- submit, decide, undo
create function crm.run_ops(p_change uuid, ops jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare op jsonb; refs jsonb := '{}'; r jsonb; out jsonb := '[]'; i int := 0;
begin
  perform set_config('crm.change_id', p_change::text, true);
  for op in select * from jsonb_array_elements(ops) loop
    i := i + 1;
    begin
      r := crm.run_op(op, refs);
    exception
      when raise_exception then raise exception 'step %: %', i, sqlerrm;
      when unique_violation then
        raise exception 'step %: taken: %', i, case when sqlerrm like '%companies_domain%' then 'another company already has that domain; use upsert to update it'
          when sqlerrm like '%segments_name%' then 'there is already a segment with that name'
          when sqlerrm like '%workflows_name%' then 'there is already a workflow with that name'
          when sqlerrm like '%templates_name%' then 'there is already a template with that name'
          when sqlerrm like '%booking_pages_slug%' then 'another booking page has that address' else sqlerrm end;
      when check_violation or not_null_violation then
        raise exception 'step %: bad_value: %', i, case when sqlerrm like '%contact_has_something%' then 'a contact needs a name, an email or a phone' else sqlerrm end;
      when invalid_text_representation or invalid_datetime_format or datetime_field_overflow or numeric_value_out_of_range or foreign_key_violation then
        raise exception 'step %: bad_value: %', i, sqlerrm;
    end;
    if op ->> 'ref' is not null then refs := refs || jsonb_build_object(op ->> 'ref', r ->> 'id'); end if;
    out := out || jsonb_build_array(r);
  end loop;
  perform set_config('crm.change_id', '', true);
  return out;
end $$;

-- What a change does, row by row, for the Review screen.
create function crm.preview_of(p_change uuid) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('tbl', tbl, 'id', row_id, 'before', before, 'after', after,
      'title', case tbl when 'contacts' then crm.title_of('contact', row_id) when 'companies' then crm.title_of('company', row_id)
        when 'deals' then crm.title_of('deal', row_id) when 'tasks' then crm.title_of('task', row_id) end) order by id), '[]')
  from crm.change_rows where change_id = p_change and tbl not in ('activity_links', 'email_people')
    and not (tbl = 'activities' and coalesce(after ->> 'kind', '') not in ('note', 'call', 'email', 'meeting'))
    -- enough to judge a large import by; its totals are in the result
    and id < coalesce((select r.id from crm.change_rows r where r.change_id = p_change and r.tbl in ('contacts', 'companies', 'deals', 'tasks') order by r.id offset 200 limit 1), 9223372036854775807) $$;

create function crm.summary(c crm.changes) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_strip_nulls(jsonb_build_object('review_id', c.id, 'status', case c.status when 'applied' then 'approved' else c.status end,
    'held_because', c.guard, 'suggestion', case when c.feedback_done_at is null then c.feedback end, 'waits_for', case when c.status in ('pending', 'preview') then to_jsonb(c.waits_for) end, 'reason', c.note, 'edited', nullif(c.edited, false),
    'results', c.result, 'at', c.created_at)) $$;

create function crm.submit(p_kind text, p_actor text, p_bot uuid, ops jsonb, meta jsonb default '{}') returns crm.changes
language plpgsql set search_path = '' as $$
declare c crm.changes; cid uuid := gen_random_uuid(); res jsonb; prev jsonb; waits text[] := '{}'; op jsonb; cls text; dry boolean := coalesce((meta ->> 'dry_run')::boolean, false); pol jsonb := crm.setting('approval');
  made int; recent int; touched int; held text; halt boolean := false; lim int := (crm.setting('bulk_limit') #>> '{}')::int; sref text := meta ->> 'source_ref';
begin
  if ops is null or jsonb_typeof(ops) <> 'array' or jsonb_array_length(ops) = 0 then raise exception 'bad_ops: send a list of operations'; end if;
  if jsonb_array_length(ops) > 2000 then raise exception 'too_many: at most 2000 operations in one change'; end if;
  if jsonb_array_length(ops) > 1 and ops @> '[{"op":"import"}]' then raise exception 'bad_ops: send an import on its own'; end if;
  if sref is not null and not dry then
    -- two calls with the same source_ref at once must not both go through
    perform pg_advisory_xact_lock(hashtext('crm.source_ref:' || sref));
    select * into c from crm.changes where source_ref = sref;
    if c.id is not null then
      if c.bot_id is distinct from p_bot then raise exception 'taken: that source_ref belongs to someone else'; end if;
      return c;
    end if;
  end if;
  for op in select * from jsonb_array_elements(ops) loop
    if crm.op_classes(op) is null then raise exception 'unknown_op: %', coalesce(op ->> 'op', 'none'); end if;
    foreach cls in array crm.op_classes(op) loop
      if p_kind = 'bot' and (cls in ('merge', 'delete', 'automation', 'send', 'public') or coalesce(pol ->> cls, 'ask') <> 'auto') and not cls = any (waits) then waits := waits || cls; end if;
    end loop;
  end loop;
  -- one batch at a time per bot, so the hourly count below cannot be raced
  if p_bot is not null then perform pg_advisory_xact_lock(hashtext('crm.bot:' || p_bot)); end if;
  perform set_config('crm.actor_kind', p_kind, true), set_config('crm.actor', p_actor, true);
  begin
    res := crm.run_ops(cid, ops);
    prev := crm.preview_of(cid);
    if p_kind = 'bot' then
      select count(*) filter (where before is null and tbl in ('contacts', 'companies', 'deals')), count(distinct row_id)
        into made, touched from crm.change_rows where change_id = cid and tbl in ('contacts', 'companies', 'deals', 'tasks');
      -- many small batches count as one big one
      select count(*) into recent from crm.change_rows r join crm.changes h on h.id = r.change_id
        where h.bot_id = p_bot and h.status = 'applied' and h.created_at > now() - interval '1 hour' and h.decided_at is null
          and r.before is null and r.tbl in ('contacts', 'companies', 'deals');
      if (made > 0 and made + recent > lim) or touched > lim * 5 then waits := waits || 'big_batch'::text; end if;
      if not dry then
        select g.why, g.stop into held, halt from crm.guard(p_bot, cid, ops) g;
        if held is not null then waits := waits || case when halt then 'loop' else 'looks_wrong' end; end if;
      end if;
    end if;
    if waits <> '{}' or dry then raise exception using errcode = 'CRM01', message = 'dry run'; end if;
  exception when sqlstate 'CRM01' then
    -- rolled back; only the preview is kept, and an import's totals
    res := (select jsonb_agg(x - array['import_id', 'segment_id', 'id']) from jsonb_array_elements(res) x where dry or x ? 'rows_processed');
  end;
  perform set_config('crm.change_id', '', true);
  if dry then
    c.status := 'preview'; c.waits_for := waits; c.result := res; c.ops := '[]'; c.created_at := now();
    return c;
  end if;
  insert into crm.changes (id, actor_kind, actor, bot_id, asked_by, reason, source_ref, ops, status, waits_for, preview, result, guard)
  values (cid, p_kind, p_actor, p_bot, left(meta ->> 'asked_by', 100), left(meta ->> 'reason', 2000), sref, ops,
    case when waits = '{}' then 'applied' else 'pending' end, waits, case when waits <> '{}' then prev end, res, held) returning * into c;
  if halt then perform crm.stop_bot(p_bot, held); end if;
  if meta ->> 'answers' is not null and p_bot is not null then
    perform crm.answer_feedback(p_bot, meta ->> 'answers', null);
    update crm.changes set answers = (meta ->> 'answers')::uuid where id = c.id returning * into c;
  end if;
  if c.status = 'applied' then perform crm.set_off(c.id); end if;
  return c;
end $$;

create function crm.decide(p_id uuid, approve boolean, p_note text, p_ops jsonb default null) returns crm.changes language plpgsql set search_path = '' as $$
declare c crm.changes; res jsonb; err text;
begin
  select * into c from crm.changes where id = p_id for update;
  if c.id is null then raise exception 'not_found: no such change'; end if;
  if c.status not in ('pending', 'failed') then raise exception 'already_decided: this was already %', c.status; end if;
  if not approve then
    update crm.changes set status = 'rejected', note = p_note, decided_at = now() where id = p_id returning * into c;
    return c;
  end if;
  -- the change stays the bot's work; the owner allowed it
  perform set_config('crm.actor_kind', c.actor_kind, true), set_config('crm.actor', c.actor, true);
  begin
    res := crm.run_ops(p_id, coalesce(p_ops, c.ops));
  exception when raise_exception then err := sqlerrm;
  end;
  perform set_config('crm.change_id', '', true);
  update crm.changes set status = case when err is null then 'applied' else 'failed' end, note = coalesce(err, p_note), result = res,
    edited = p_ops is not null and p_ops <> c.ops, ops = coalesce(p_ops, c.ops), decided_at = now() where id = p_id returning * into c;
  if err is null then perform crm.set_off(c.id); end if;
  return c;
end $$;

create function crm.undo(p_id uuid, p_actor text) returns crm.changes language plpgsql set search_path = '' as $$
declare c crm.changes; u crm.changes; r crm.change_rows; cur jsonb; k text; back jsonb; cols text; cid uuid := gen_random_uuid(); who text; ck text; cus jsonb;
  -- undoing an import leaves alone what was edited since; anything else is undone whole or not at all
  soft boolean; left_ int := 0; moved text;
begin
  select * into c from crm.changes where id = p_id for update;
  if c.id is null or c.status <> 'applied' then raise exception 'cannot_undo: only a saved change can be undone'; end if;
  if c.undoes is not null then raise exception 'cannot_undo: this is itself an undo'; end if;
  perform set_config('crm.actor_kind', 'owner', true), set_config('crm.actor', p_actor, true), set_config('crm.quiet_links', 'on', true);
  perform set_config('crm.change_id', cid::text, true);
  soft := c.ops @> '[{"op":"import"}]';
  if soft then perform set_config('crm.import_id', p_id::text, true); end if;
  for r in select * from crm.change_rows where change_id = p_id order by id desc loop
    execute format('select to_jsonb(t) from crm.%I t where id = $1', r.tbl) into cur using r.row_id;
    who := coalesce(r.after ->> 'name', r.after ->> 'title', r.after ->> 'label', nullif(concat_ws(' ', r.after ->> 'first_name', r.after ->> 'last_name'), ''), 'a record');
    if r.tbl = 'activities' then
      if r.after ->> 'kind' in ('note', 'call', 'email', 'meeting') and r.before is null then
        update crm.activities set retracted_at = now() where id = r.row_id and retracted_at is null;
      elsif r.before is not null then
        update crm.activities set retracted_at = (r.before ->> 'retracted_at')::timestamptz where id = r.row_id;
      end if;
    elsif r.tbl = 'activity_links' then
      -- only copies made by a merge go away; an entry's own links stay
      if exists (select 1 from crm.activities a where a.id = (r.after ->> 'activity_id')::uuid and a.change_id is distinct from p_id) then
        delete from crm.activity_links where id = r.row_id;
      end if;
    elsif r.before is null then -- it was made by this change
      if cur is null then continue; end if;
      if r.tbl = 'email_people' and cur ->> 'state' <> 'waiting' then raise exception 'changed_since: some of these emails were already sent'; end if;
      if r.tbl in ('links', 'segment_members', 'email_people') then execute format('delete from crm.%I where id = $1', r.tbl) using r.row_id; continue; end if;
      if exists (select 1 from crm.change_rows x join crm.changes h on h.id = x.change_id
                 where x.row_id = r.row_id and x.id > r.id and x.change_id <> p_id and h.status = 'applied' and x.before is not null) then
        if soft then left_ := left_ + 1; continue; end if;
        raise exception 'changed_since: "%" was edited after this change. Archive it instead', who;
      end if;
      if r.tbl = 'pipelines' and exists (select 1 from crm.deals d where d.pipeline_id = r.row_id and d.archived_at is null)
         or r.tbl = 'stages' and exists (select 1 from crm.deals d where d.stage_id = r.row_id and d.archived_at is null) then
        raise exception 'changed_since: deals are using "%"', who;
      end if;
      execute format('update crm.%I set archived_at = now() where id = $1 and archived_at is null', r.tbl) using r.row_id;
    elsif r.after is null then -- it was removed by this change
      if r.tbl in ('links', 'segment_members') then
        execute format('insert into crm.%1$I select * from jsonb_populate_record(null::crm.%1$I, $1) on conflict do nothing', r.tbl) using r.before;
      end if;
    else
      back := '{}'; moved := null;
      for k in select key from jsonb_each(r.after) where value is distinct from r.before -> key
          and key not in ('updated_at', 'status', 'stage_since', 'closed_at', 'completed_at', 'custom') loop
        if cur -> k is distinct from r.after -> k then
          if soft then moved := k; continue; end if;
          raise exception 'changed_since: "%" of "%" was changed again after this', k, who;
        end if;
        back := back || jsonb_build_object(k, r.before -> k);
      end loop;
      if r.tbl = 'tasks' and r.after -> 'status' <> r.before -> 'status' then
        if cur -> 'status' <> r.after -> 'status' then raise exception 'changed_since: "%" was changed again after this', who; end if;
        back := back || jsonb_build_object('status', r.before -> 'status', 'completed_at', r.before -> 'completed_at');
      end if;
      if r.after -> 'custom' is distinct from r.before -> 'custom' then
        cus := cur -> 'custom';
        for ck in select distinct key from (select jsonb_object_keys(r.after -> 'custom') key union select jsonb_object_keys(r.before -> 'custom')) z
            where r.after -> 'custom' -> key is distinct from r.before -> 'custom' -> key loop
          if cus -> ck is distinct from r.after -> 'custom' -> ck then
            if soft then moved := ck; continue; end if;
            raise exception 'changed_since: "%" of "%" was changed again after this', ck, who;
          end if;
          cus := (cus - ck) || case when r.before -> 'custom' ? ck then jsonb_build_object(ck, r.before -> 'custom' -> ck) else '{}' end;
        end loop;
        back := back || jsonb_build_object('custom', cus);
      end if;
      if moved is not null then left_ := left_ + 1; end if;
      if back <> '{}' then
        select string_agg(format('%I', z), ', ') into cols from jsonb_object_keys(back) z;
        execute format('update crm.%1$I set (%2$s) = (select %2$s from jsonb_populate_record(null::crm.%1$I, $1)) where id = $2', r.tbl, cols) using back, r.row_id;
      end if;
    end if;
  end loop;
  perform set_config('crm.change_id', '', true), set_config('crm.quiet_links', 'off', true), set_config('crm.import_id', '', true);
  insert into crm.changes (id, actor_kind, actor, ops, status, undoes, reason, note) values (cid, 'owner', p_actor, '[]', 'applied', p_id, 'Undo',
    case when left_ > 0 then left_ || ' edited since the import and left as they are' end) returning * into u;
  update crm.changes set status = 'undone' where id = p_id;
  return u;
end $$;
