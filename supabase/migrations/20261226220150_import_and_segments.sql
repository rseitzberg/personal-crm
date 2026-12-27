-- Segments (saved groups of records) and imports (many rows from a table at once).

-- ---------------------------------------------------------------- segments
create function crm.find_segment(p text) returns crm.segments language plpgsql stable set search_path = '' as $$
declare s crm.segments;
begin
  select * into s from crm.segments where archived_at is null and (id::text = lower(p) or lower(name) = lower(btrim(p))) order by (id::text = lower(p)) desc limit 1;
  if s.id is null then raise exception 'not_found: no segment "%"', coalesce(p, ''); end if;
  return s;
end $$;

-- "Is in this segment" as part of a filter. Segments may build on each other; filter_sql stops a circle.
create function crm.segment_sql(obj text, a text, p text, depth int) returns text language plpgsql stable set search_path = '' as $$
declare s crm.segments := crm.find_segment(p);
begin
  if s.object <> obj then raise exception 'bad_filter: the segment "%" holds another kind of record', s.name; end if;
  if s.kind = 'active' then return crm.filter_sql(obj, a, s.filter, depth + 1); end if;
  return format('exists (select 1 from crm.segment_members m%1$s where m%1$s.segment_id = %2$L::uuid and m%1$s.record_id = %3$s.id)', depth, s.id, a);
end $$;

create function crm.segment_count(s crm.segments) returns int language plpgsql stable set search_path = '' as $$
declare n int;
begin
  execute format('select count(*) from crm.%I r where r.archived_at is null and %s', crm.tbl(s.object), crm.segment_sql(s.object, 'r', s.id::text, 0)) into n;
  return n;
end $$;

create function crm.segments_of(obj text, p uuid) returns jsonb language plpgsql stable set search_path = '' as $$
declare s crm.segments; hit boolean; out jsonb := '[]';
begin
  for s in select * from crm.segments x where x.object = obj and x.archived_at is null order by lower(x.name) loop
    execute format('select exists (select 1 from crm.%I r where r.id = $1 and %s)', crm.tbl(obj), crm.segment_sql(obj, 'r', s.id::text, 0)) into hit using p;
    if hit then out := out || jsonb_build_array(jsonb_build_object('id', s.id, 'name', s.name, 'kind', s.kind)); end if;
  end loop;
  return out;
end $$;

create function crm.r_segments(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'object', s.object, 'kind', s.kind, 'filter', s.filter, 'member_count', crm.segment_count(s),
      'created_by', s.created_by, 'created_at', s.created_at) order by lower(s.name)), '[]')
  from crm.segments s where s.archived_at is null and (p ->> 'id' is null or s.id::text = p ->> 'id') and (p ->> 'object' is null or s.object = p ->> 'object') $$;

create function crm.segment_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare what text := op ->> 'op'; s crm.segments; obj text := coalesce(op ->> 'object', 'contact'); knd text := coalesce(op ->> 'kind', case when op ? 'filter' then 'active' else 'static' end); n int := 0;
begin
  if what = 'create_segment' then
    if obj not in ('contact', 'company', 'deal') then raise exception 'unknown_object: a segment holds contacts, companies or deals'; end if;
    if knd not in ('active', 'static') then raise exception 'bad_value: kind must be active or static'; end if;
    if knd = 'active' and coalesce(op -> 'filter', '{}') = '{}' then raise exception 'bad_filter: an active segment needs at least one rule'; end if;
    perform crm.filter_sql(obj, 'r', op -> 'filter');
    insert into crm.segments (object, name, kind, filter, created_by) values (obj, btrim(op ->> 'name'), knd, case when knd = 'active' then op -> 'filter' end, crm.actor()) returning * into s;
    if knd = 'static' and coalesce(op -> 'filter', '{}') <> '{}' then
      execute format('insert into crm.segment_members (segment_id, record_id) select $1, r.id from crm.%I r where r.archived_at is null and %s', crm.tbl(obj), crm.filter_sql(obj, 'r', op -> 'filter')) using s.id;
    end if;
  else
    s := crm.find_segment(crm.ref(refs, op ->> 'id'));
  end if;

  if what = 'update_segment' then
    if op ? 'filter' and s.kind = 'static' then raise exception 'bad_value: a static segment has no rules; add or remove records instead'; end if;
    if op ? 'filter' and coalesce(op -> 'filter', '{}') = '{}' then raise exception 'bad_filter: an active segment needs at least one rule'; end if;
    update crm.segments set name = coalesce(btrim(op ->> 'name'), name), filter = coalesce(op -> 'filter', filter) where id = s.id;
    perform crm.segment_sql(s.object, 'r', s.id::text, 0); -- refuses rules that cannot run, or that lead back here
  elsif what = 'archive_segment' then
    if exists (select 1 from crm.segments x where x.archived_at is null and x.id <> s.id and (strpos(x.filter::text, s.id::text) > 0)) or
       exists (select 1 from crm.views v where strpos(v.definition::text, s.id::text) > 0) or
       exists (select 1 from crm.workflows w where w.archived_at is null and strpos(w.trigger::text || w.steps::text, s.id::text) > 0) or
       exists (select 1 from crm.emails e where e.archived_at is null and e.state = 'draft' and s.id = any (e.segments)) then
      raise exception 'in_use: another segment, a saved view, a workflow or an email draft uses "%"', s.name;
    end if;
    update crm.segments set archived_at = now() where id = s.id;
  end if;

  if what in ('segment_add', 'segment_remove') or (what = 'create_segment' and op ? 'records') then
    if s.kind <> 'static' then raise exception 'bad_value: "%" fills itself from its rules; records cannot be added or removed by hand', s.name; end if;
    if jsonb_typeof(op -> 'records') is distinct from 'array' then raise exception 'bad_value: "records" must be a list of ids'; end if;
    if what = 'segment_remove' then
      delete from crm.segment_members where segment_id = s.id and record_id in (select crm.live_id(s.object, crm.ref(refs, x)) from jsonb_array_elements_text(op -> 'records') x);
    else
      insert into crm.segment_members (segment_id, record_id) select s.id, crm.live_id(s.object, crm.ref(refs, x)) from jsonb_array_elements_text(op -> 'records') x on conflict do nothing;
    end if;
    get diagnostics n = row_count;
    return jsonb_build_object('segment', s.id, 'id', s.id, 'changed', n);
  end if;
  return jsonb_build_object('segment', s.id, 'id', s.id);
end $$;

-- ---------------------------------------------------------------- imports
-- Which field a column most likely belongs to, from its heading. Knows Google Contacts, HubSpot and Outlook exports.
create function crm.guess_map(cols jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare h text; k text; t text; out jsonb := '[]'; used text[] := '{}'; heads text[]; co boolean;
  person jsonb := '{"firstname":"first_name","givenname":"first_name","lastname":"last_name","familyname":"last_name","surname":"last_name","fullname":"full_name","contactname":"full_name","contact":"full_name","name":"full_name",
    "email":"email","emailaddress":"email","mail":"email","phone":"phone","phonenumber":"phone","mobile":"phone","mobilephone":"phone","mobilenumber":"phone","cell":"phone","cellphone":"phone","telephone":"phone","tel":"phone","homephone":"phone","workphone":"phone","businessphone":"phone","primaryphone":"phone",
    "jobtitle":"job_title","title":"job_title","role":"job_title","position":"job_title","organizationtitle":"job_title","address":"address","homeaddress":"address","address1formatted":"address","streetaddress":"address","birthday":"birthday","dateofbirth":"birthday",
    "source":"source","leadsource":"source","note":"note","notes":"note","comments":"note","stage":"lifecycle_stage"}';
  firm jsonb := '{"company":"name","companyname":"name","organization":"name","organizationname":"name","organisation":"name","business":"name","businessname":"name","account":"name","accountname":"name","employer":"name",
    "domain":"domain","companydomain":"domain","companydomainname":"domain","website":"website","websiteurl":"website","companywebsite":"website","web":"website","url":"website","website1value":"website",
    "industry":"industry","companyphone":"phone","companyaddress":"address","aboutus":"description","description":"description"}';
begin
  if cols is null or jsonb_typeof(cols) <> 'array' then raise exception 'bad_map: columns must be a list of headings'; end if;
  select array_agg(regexp_replace(lower(coalesce(x, '')), '[^a-z0-9]+', '', 'g') order by n) into heads from jsonb_array_elements_text(cols) with ordinality z(x, n);
  if heads is null then return out; end if;
  -- a file about companies: something says company, nothing says person
  co := exists (select 1 from unnest(heads) x where firm ? x) and not exists (select 1 from unnest(heads) x where x ~ '^(e?mail|first|last|given|family|full|surname|contact|jobtitle|birthday)');
  foreach h in array heads loop
    t := null;
    k := case when h ~ '^email[0-9]+(value|address)?$' then 'email' when h ~ '^phone[0-9]+(value|number)?$' then 'phone' else h end;
    if co then
      if firm ? k then t := 'company.' || (firm ->> k); elsif k = 'name' then t := 'company.name';
      elsif person ->> k in ('phone', 'address') then t := 'company.' || (person ->> k); end if;
    else
      if person ? k then t := 'contact.' || (person ->> k); elsif firm ? k then t := 'company.' || (firm ->> k); end if;
    end if;
    if t is null then
      select f.object || '.' || f.key into t from crm.fields f where f.archived_at is null and not f.read_only and f.type not in ('user', 'record') and f.object in ('contact', 'company')
          and k <> '' and k in (regexp_replace(lower(f.label), '[^a-z0-9]+', '', 'g'), replace(f.key, '_', ''), f.object || regexp_replace(lower(f.label), '[^a-z0-9]+', '', 'g'))
        order by (f.object = case when co then 'company' else 'contact' end) desc limit 1;
    end if;
    -- a second address or number goes with the others; any other repeat is left for a person to decide
    if t = any (used) then t := case t when 'contact.email' then 'contact.more_emails' when 'contact.phone' then 'contact.more_phones' when 'contact.note' then t end; end if;
    if t is not null then used := used || t; end if;
    out := out || jsonb_build_array(t);
  end loop;
  return out;
end $$;

-- Drops the cells that do not fit their field and reports them, so the rest of the row still gets in.
create function crm.fitting(obj text, vals jsonb, line int, heads jsonb, out errs jsonb, out ok jsonb) language plpgsql stable set search_path = '' as $$
declare k text; v jsonb; f crm.fields;
begin
  errs := '[]'; ok := '{}';
  for k, v in select * from jsonb_each(vals) loop
    begin
      select * into f from crm.fields x where x.object = obj and x.key = k;
      perform crm.check_value(f, v);
      ok := ok || jsonb_build_object(k, v);
    exception when others then
      errs := errs || jsonb_build_array(jsonb_build_object('row', line, 'column', heads ->> (obj || '.' || k), 'value', left(v #>> '{}', 80),
        'problem', case when f.type = 'enum' then 'is not one of the choices for ' || f.label else 'does not fit ' || f.label end));
    end;
  end loop;
end $$;

-- Finds or makes the record a row is about. Returns null when an existing one should be left alone.
create function crm.import_one(obj text, vals jsonb, keep text[], upd boolean, out rid uuid, out skipped boolean) language plpgsql set search_path = '' as $$
declare cur jsonb; k text; ids uuid[]; more text; same boolean;
begin
  skipped := false;
  if obj = 'company' and not vals ? 'name' then vals := vals || jsonb_build_object('name', crm.clean_domain(coalesce(vals ->> 'domain', vals ->> 'website'))); k := 'named'; end if;
  rid := crm.find_match(obj, vals);
  if rid is null and obj = 'contact' and not vals ?| array['email', 'phone'] then
    -- a name is all there is, so the same name twice is taken to be the same person
    select array_agg(m.id) into ids from crm.matches(obj, vals) m;
    if cardinality(ids) = 1 then rid := ids[1]; end if;
  end if;
  if rid is null then rid := crm.save(obj, null, vals, '{}'); return; end if;
  if not upd then skipped := true; return; end if;
  if k = 'named' then vals := vals - 'name'; end if;
  execute format('select crm.flat(to_jsonb(r)) from crm.%I r where id = $1', crm.tbl(obj)) into cur using rid;
  foreach k in array array['email', 'phone'] loop
    more := 'more_' || k || 's';
    if obj = 'contact' and vals ? k and cur ->> k is not null then
      same := case k when 'email' then lower(vals ->> k) = cur ->> k else crm.phone_key(vals ->> k) = crm.phone_key(cur ->> k) end;
      -- already known, or protected: the main one stays, and a new one joins the others
      if same or (cur -> more) ? lower(vals ->> k) then vals := vals - k;
      elsif k = any (keep) then vals := (vals - k) || jsonb_build_object(more, coalesce(vals -> more, '[]') || jsonb_build_array(vals ->> k));
      else vals := vals || jsonb_build_object(more, coalesce(vals -> more, '[]') || jsonb_build_array(cur ->> k)); end if;
    end if;
    -- lists grow; they are never replaced
    if vals ? more then
      select vals || jsonb_build_object(more, jsonb_agg(distinct z)) into vals from (
        select case k when 'email' then lower(btrim(x)) else btrim(x) end z from jsonb_array_elements_text((cur -> more) || (vals -> more)) x) q
        where z is distinct from coalesce(vals ->> k, cur ->> k);
      if vals -> more = 'null' then vals := vals - more; end if;
    end if;
  end loop;
  select coalesce(jsonb_object_agg(key, value), '{}') into vals from jsonb_each(vals)
    where key in ('more_emails', 'more_phones') or not (key = any (keep) and coalesce(cur -> key, 'null') <> 'null');
  if vals <> '{}' then perform crm.save(obj, rid, vals, '{}'); end if;
end $$;

-- The tables grow while this runs, so the planner's idea of their size is out of date; without these settings it reads them whole for every row.
create function crm.run_import(op jsonb) returns jsonb language plpgsql set search_path = '' set enable_seqscan = off set enable_hashjoin = off set enable_mergejoin = off as $$
declare cols jsonb := op -> 'columns'; m jsonb := op -> 'map'; keep jsonb := op -> 'keep'; upd boolean := coalesce((op ->> 'update_existing')::boolean, true);
  nm text := coalesce(nullif(btrim(op ->> 'name'), ''), 'Import of ' || to_char(crm.today(), 'YYYY-MM-DD')); iid uuid := gen_random_uuid();
  targets text[]; heads jsonb := '{}'; t text; o text; k text; f crm.fields; i int; n int; line int; r jsonb; v text; cv jsonb; ov jsonb; note text; parts text[];
  kc text[]; ko text[]; pid uuid; coid uuid; errs jsonb := '[]'; bad jsonb; nerr int := 0; done_ int := 0; blank int := 0; failed int := 0; skips int := 0; sk1 boolean; sk2 boolean; ids uuid[] := '{}';
  chg uuid := nullif(current_setting('crm.change_id', true), '')::uuid; sid uuid; made int; upds int; lnk int; mp int; mo int; msg text; seg_obj text; s jsonb;
begin
  if jsonb_typeof(cols) is distinct from 'array' or jsonb_typeof(op -> 'rows') is distinct from 'array' then raise exception 'bad_import: send columns (headings) and rows (lists of values)'; end if;
  if jsonb_array_length(op -> 'rows') = 0 then raise exception 'bad_import: there are no rows'; end if;
  if jsonb_array_length(op -> 'rows') > 2000 then raise exception 'too_many: at most 2000 rows at a time'; end if;
  if m is null or jsonb_typeof(m) = 'null' then m := crm.guess_map(cols);
  elsif jsonb_typeof(m) = 'object' then select jsonb_agg(m -> x order by z) into m from jsonb_array_elements_text(cols) with ordinality q(x, z); end if;
  n := jsonb_array_length(cols);
  for i in 0 .. n - 1 loop
    t := nullif(btrim(m ->> i), '');
    if t is not null then
      o := split_part(t, '.', 1); k := split_part(t, '.', 2);
      if t not in ('contact.full_name', 'contact.note') then
        select * into f from crm.fields x where x.object = o and x.key = k and x.archived_at is null;
        if o not in ('contact', 'company') or f.id is null or f.read_only or f.type in ('user', 'record') then raise exception 'bad_map: "%" is not a field to import into', t; end if;
      end if;
      if t = any (targets) and t <> 'contact.note' and k not in ('more_emails', 'more_phones') then raise exception 'bad_map: two columns go to "%"', t; end if;
      heads := heads || jsonb_build_object(t, cols ->> i);
      if t = 'contact.full_name' then heads := heads || jsonb_build_object('contact.first_name', cols ->> i, 'contact.last_name', cols ->> i); end if;
    end if;
    targets := targets || t;
  end loop;
  if heads = '{}' then raise exception 'bad_map: match at least one column to a field'; end if;
  seg_obj := case when exists (select 1 from unnest(targets) x where x like 'contact.%') then 'contact' else 'company' end;
  -- fields whose existing value must survive
  if keep = 'true' then keep := to_jsonb(array_remove(targets, null)); end if;
  select coalesce(array_agg(split_part(x, '.', 2)) filter (where x like 'contact.%'), '{}'), coalesce(array_agg(split_part(x, '.', 2)) filter (where x like 'company.%'), '{}') into kc, ko
    from jsonb_array_elements_text(case when jsonb_typeof(keep) = 'array' then keep else '[]' end) x;
  if 'full_name' = any (kc) then kc := kc || array['first_name', 'last_name']; end if;
  perform set_config('crm.import_id', iid::text, true), set_config('crm.quiet_links', 'on', true);

  for r, line in select x, ord + 1 from jsonb_array_elements(op -> 'rows') with ordinality q(x, ord) loop
    cv := '{}'; ov := '{}'; note := null; pid := null; coid := null; sk1 := false; sk2 := false;
    for i in 1 .. n loop
      t := targets[i]; v := btrim(r ->> (i - 1));
      continue when t is null or coalesce(v, '') = '';
      o := split_part(t, '.', 1); k := split_part(t, '.', 2);
      if t = 'contact.note' then note := concat_ws(E'\n', note, v);
      elsif t = 'contact.full_name' then
        parts := regexp_split_to_array(v, '\s+');
        cv := jsonb_build_object('first_name', case when cardinality(parts) > 1 then array_to_string(parts[1:cardinality(parts) - 1], ' ') else v end) || case when cardinality(parts) > 1 then jsonb_build_object('last_name', parts[cardinality(parts)]) else '{}' end || cv;
      elsif k in ('more_emails', 'more_phones') then
        cv := cv || jsonb_build_object(k, coalesce(cv -> k, '[]') || to_jsonb(regexp_split_to_array(v, '\s*:::\s*')));
      elsif t in ('contact.email', 'contact.phone') and strpos(v, ':::') > 0 then -- how Google writes several in one cell
        parts := regexp_split_to_array(v, '\s*:::\s*');
        cv := cv || jsonb_build_object(k, parts[1], 'more_' || k || 's', coalesce(cv -> ('more_' || k || 's'), '[]') || to_jsonb(parts[2:]));
      elsif o = 'contact' then cv := cv || jsonb_build_object(k, v);
      else ov := ov || jsonb_build_object(k, v); end if;
    end loop;
    if cv = '{}' and ov = '{}' then blank := blank + 1; continue; end if;
    done_ := done_ + 1;
    begin
      if ov ?| array['name', 'domain', 'website'] then
        begin select q.rid, q.skipped into coid, sk2 from crm.import_one('company', ov, ko, upd) q;
        exception when raise_exception then
          if sqlerrm not like 'bad_value%' then raise; end if;
          select q.errs, q.ok into bad, ov from crm.fitting('company', ov, line, heads) q;
          nerr := nerr + jsonb_array_length(bad); errs := errs || bad;
          if ov ?| array['name', 'domain', 'website'] then select q.rid, q.skipped into coid, sk2 from crm.import_one('company', ov, ko, upd) q; end if;
        end;
      end if;
      if cv ?| array['first_name', 'last_name', 'email', 'phone'] then
        begin select q.rid, q.skipped into pid, sk1 from crm.import_one('contact', cv, kc, upd) q;
        exception when raise_exception then
          if sqlerrm not like 'bad_value%' then raise; end if;
          select q.errs, q.ok into bad, cv from crm.fitting('contact', cv, line, heads) q;
          nerr := nerr + jsonb_array_length(bad); errs := errs || bad;
          select q.rid, q.skipped into pid, sk1 from crm.import_one('contact', cv, kc, upd) q;
        end;
      elsif cv <> '{}' then
        raise exception 'the contact has no name, email or phone';
      end if;
      if pid is not null and coid is not null then perform crm.set_link('contact', pid, 'company', coid, null); end if;
      -- the same note again, from the same file imported twice, is not added twice
      if pid is not null and note is not null and not sk1 and not exists (select 1 from crm.activity_links l join crm.activities a on a.id = l.activity_id
          where l.object = 'contact' and l.object_id = pid and a.kind = 'note' and a.body = note and a.retracted_at is null) then
        perform crm.add_activity('note', null, note, '{}', jsonb_build_array(jsonb_build_object('object', 'contact', 'id', pid)));
      end if;
      if sk1 or (pid is null and sk2) then skips := skips + 1; end if;
      ids := ids || case seg_obj when 'contact' then pid else coid end;
    exception when raise_exception or check_violation or unique_violation or not_null_violation then
      msg := case when sqlerrm like 'ambiguous_match%' then 'matches more than one record that is already here (' || coalesce(substring(sqlerrm from 'share this (\w+)'), 'same details') || ')'
        when sqlerrm like '%contact_has_something%' then 'the contact has no name, email or phone' when sqlerrm like '%companies_domain%' then 'another company already has that domain'
        else regexp_replace(sqlerrm, '^[a-z_]+: ', '') end;
      failed := failed + 1; nerr := nerr + 1; errs := errs || jsonb_build_array(jsonb_build_object('row', line, 'problem', msg));
    end;
  end loop;
  perform set_config('crm.quiet_links', 'off', true);

  -- counted from what really changed, not from what was attempted
  select count(*) filter (where new_ and tbl <> 'links'), count(*) filter (where not new_ and tbl <> 'links'), count(*) filter (where new_ and tbl = 'links'),
      count(*) filter (where new_ and tbl = 'contacts'), count(*) filter (where new_ and tbl = 'companies') into made, upds, lnk, mp, mo
    from (select tbl, row_id, bool_or(before is null) new_ from crm.change_rows where change_id = chg and tbl in ('contacts', 'companies', 'links') group by 1, 2) z;
  if nullif(btrim(op ->> 'segment'), '') is not null then
    insert into crm.segments (object, name, kind, created_by) values (seg_obj, btrim(op ->> 'segment'), 'static', crm.actor()) returning id into sid;
    insert into crm.segment_members (segment_id, record_id) select distinct sid, x from unnest(ids) x where x is not null;
  end if;
  s := jsonb_strip_nulls(jsonb_build_object('import_id', iid, 'segment_id', sid, 'name', nm, 'rows_processed', done_, 'records_created', made, 'contacts_created', mp, 'companies_created', mo, 'records_updated', upds,
    'associations_created', lnk, 'rows_already_here', skips, 'rows_failed', failed, 'error_count', nerr,
    'errors', (select coalesce(jsonb_agg(x order by ord), '[]') from jsonb_array_elements(errs) with ordinality q(x, ord) where ord <= 100)));
  insert into crm.imports (id, name, change_id, columns, map, summary, created_by) values (iid, nm, chg, cols, m, s, crm.actor());
  perform set_config('crm.import_id', '', true);
  perform crm.add_activity('imported', nm, null, jsonb_build_object('created', made, 'updated', upds, 'failed', failed), '[]');
  return s;
end $$;

create function crm.r_imports(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name, 'created_at', i.created_at, 'by', i.created_by, 'by_kind', c.actor_kind, 'change_id', i.change_id,
      'status', c.status, 'summary', i.summary) order by i.created_at desc), '[]')
  from (select * from crm.imports x where p ->> 'id' is null or x.id::text = p ->> 'id' order by created_at desc limit least(coalesce((p ->> 'limit')::int, 50), 100)) i join crm.changes c on c.id = i.change_id $$;
