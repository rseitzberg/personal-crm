-- Reading, and the only doors into the CRM (schema crm_api, at the end).

-- A large import takes longer than the few seconds a request normally gets, hence statement_timeout on what saves.

-- ---------------------------------------------------------------- filters
-- A filter is {"and": [...]}, {"or": [...]}, {"not": f}, {"field": k, "op": o, "value": v}
-- or {"linked": "company", "id": "..."} / {"linked": "company", "where": f}.
create function crm.field_sql(obj text, a text, k text) returns text[] language plpgsql stable set search_path = '' as $$
declare f crm.fields;
begin
  if k in ('created_at', 'updated_at') or (obj = 'deal' and k in ('stage_since', 'closed_at')) or (obj = 'task' and k = 'completed_at') then
    return array[format('%s.%I', a, k), 'datetime']; end if;
  if k = 'created_by' then return array[a || '.created_by', 'text']; end if;
  if k = 'last_activity_at' then
    return array[format('(select max(q.at) from crm.activity_links w join crm.activities q on q.id = w.activity_id where w.object = %L and w.object_id = %s.id
      and q.retracted_at is null and q.kind in (''note'', ''call'', ''email'', ''meeting''))', obj, a), 'datetime']; end if;
  if k = 'full_name' and obj = 'contact' then
    return array[format('lower(concat_ws('' '', nullif(%1$s.first_name, ''''), %1$s.last_name))', a), 'text']; end if;
  select * into f from crm.fields x where x.object = obj and x.key = k and x.archived_at is null;
  if f.id is null then raise exception 'unknown_field: % has no field "%"', obj, k; end if;
  if f.standard then return array[format('%s.%I', a, k), f.type]; end if;
  return array[format('(%s.custom ->> %L)%s', a, k,
    case f.type when 'number' then '::numeric' when 'currency' then '::numeric' when 'date' then '::date' when 'boolean' then '::boolean' else '' end), f.type];
end $$;

create function crm.filter_sql(obj text, a text, n jsonb, depth int default 0) returns text language plpgsql stable set search_path = '' as $$
declare parts text[]; x jsonb; fs text[]; e text; ty text; op text; v jsonb; t text; d text; sub text; o2 text;
begin
  if n is null or n = '{}' or jsonb_typeof(n) = 'null' then return 'true'; end if;
  if depth > 8 then raise exception 'bad_filter: too deep'; end if;
  if n ? 'and' or n ? 'or' then
    for x in select * from jsonb_array_elements(coalesce(n -> 'and', n -> 'or')) loop parts := parts || crm.filter_sql(obj, a, x, depth + 1); end loop;
    if parts is null then return 'true'; end if;
    return '(' || array_to_string(parts, case when n ? 'and' then ' and ' else ' or ' end) || ')';
  end if;
  if n ? 'not' then return format('(%s) is not true', crm.filter_sql(obj, a, n -> 'not', depth + 1)); end if;
  if n ? 'linked' then
    o2 := n ->> 'linked'; sub := 'z' || depth;
    if o2 not in ('contact', 'company', 'deal') or o2 = obj then raise exception 'bad_filter: a % cannot be linked to "%"', obj, o2; end if;
    if n ? 'id' and not crm.is_uuid(n ->> 'id') then raise exception 'bad_filter: that is not an id'; end if;
    if obj = 'task' then
      return format('exists (select 1 from crm.%I %s where %2$s.id = %s.%I and %s and %s)', crm.tbl(o2), sub, a, o2 || '_id',
        case when n ? 'id' then format('%s.id = %L::uuid', sub, n ->> 'id') else 'true' end, crm.filter_sql(o2, sub, n -> 'where', depth + 1));
    end if;
    return format('exists (select 1 from crm.links l%1$s join crm.%2$I %3$s on %3$s.id = l%1$s.%4$I where l%1$s.%5$I = %6$s.id and %3$s.archived_at is null and %7$s and %8$s)',
      depth, crm.tbl(o2), sub, o2 || '_id', obj || '_id', a,
      case when n ? 'id' then format('%s.id = %L::uuid', sub, n ->> 'id') else 'true' end, crm.filter_sql(o2, sub, n -> 'where', depth + 1));
  end if;
  if n ? 'segment' then return crm.segment_sql(obj, a, n ->> 'segment', depth); end if;
  if not n ? 'field' then raise exception 'bad_filter: expected and, or, not, linked, segment or field'; end if;

  fs := crm.field_sql(obj, a, n ->> 'field'); e := fs[1]; ty := fs[2]; op := coalesce(n ->> 'op', 'eq'); v := n -> 'value'; t := v #>> '{}';
  if op = 'empty' then return case when ty = 'list' then format('cardinality(%s) = 0', e) else format('(%s is null)', e) end; end if;
  if op = 'not_empty' then return case when ty = 'list' then format('cardinality(%s) > 0', e) else format('(%s is not null)', e) end; end if;
  if ty in ('date', 'datetime') then
    -- dates are whole days in the owner's time zone; an exact time compares as a moment
    d := case when ty = 'date' then e else format('((%s) at time zone %L)::date', e, crm.tz()) end;
    if op in ('today', 'past', 'future') then
      return case op when 'today' then format('%s = %L::date', d, crm.today())
        when 'past' then case when ty = 'date' then format('%s < %L::date', d, crm.today()) else format('%s < now()', e) end
        else case when ty = 'date' then format('%s > %L::date', d, crm.today()) else format('%s > now()', e) end end;
    end if;
    if op = 'within_last_days' then return format('%s between %L::date and %L::date', d, crm.today() - t::int, crm.today()); end if;
    if op = 'within_next_days' then return format('%s between %L::date and %L::date', d, crm.today(), crm.today() + t::int); end if;
    if op = 'older_than_days' then return format('%s < %L::date', d, crm.today() - t::int); end if;
    if op not in ('eq', 'neq', 'gt', 'gte', 'lt', 'lte') then raise exception 'bad_filter: "%" does not work on a date', op; end if;
    if t is null then raise exception 'bad_filter: "%" needs a value', op; end if;
    if ty = 'datetime' and t ~ '\d:\d' then
      return format('%s %s %L::timestamptz', e, case op when 'eq' then '=' when 'neq' then 'is distinct from' when 'gt' then '>' when 'gte' then '>=' when 'lt' then '<' else '<=' end, t::timestamptz);
    end if;
    return format('%s %s %L::date', d, case op when 'eq' then '=' when 'neq' then 'is distinct from' when 'gt' then '>' when 'gte' then '>=' when 'lt' then '<' else '<=' end, t::date);
  end if;
  if v is null or jsonb_typeof(v) = 'null' then raise exception 'bad_filter: "%" needs a value', op; end if;
  if op = 'in' then
    if jsonb_typeof(v) <> 'array' then raise exception 'bad_filter: "in" needs a list'; end if;
    return format('lower(%s::text) in (select lower(jsonb_array_elements_text(%L::jsonb)))', e, v);
  end if;
  if ty in ('user', 'pipeline', 'stage', 'record') then
    if t = 'me' then t := (select user_id::text from crm.owners order by created_at limit 1); end if;
    if op not in ('eq', 'neq') then raise exception 'bad_filter: use eq, neq, in, empty or not_empty here'; end if;
    return format('%s::text %s %L', e, case op when 'eq' then '=' else 'is distinct from' end, t);
  end if;
  if ty in ('number', 'currency') then
    if op not in ('eq', 'neq', 'gt', 'gte', 'lt', 'lte') then raise exception 'bad_filter: "%" does not work on a number', op; end if;
    return format('%s %s %L::numeric', e, case op when 'eq' then '=' when 'neq' then 'is distinct from' when 'gt' then '>' when 'gte' then '>=' when 'lt' then '<' else '<=' end,
      regexp_replace(t, '[$,\s]', '', 'g')::numeric);
  end if;
  if ty = 'boolean' then return format('coalesce(%s, false) %s %L::boolean', e, case op when 'neq' then '<>' else '=' end, t::boolean); end if;
  if ty = 'list' then e := format('array_to_string(%s, '' '')', e); end if;
  return case op
    when 'eq' then format('lower(%s) = lower(%L)', e, t)
    when 'neq' then format('lower(%s) is distinct from lower(%L)', e, t)
    when 'contains' then format('strpos(lower(%s), lower(%L)) > 0', e, t)
    when 'not_contains' then format('coalesce(strpos(lower(%s), lower(%L)), 0) = 0', e, t)
    when 'starts' then format('starts_with(lower(%s), lower(%L))', e, t)
    else format('%s', crm.fail('bad_filter: unknown comparison "' || op || '"')) end;
exception when invalid_text_representation or invalid_datetime_format or datetime_field_overflow then
  raise exception 'bad_filter: "%" is not a valid value for %', t, n ->> 'field';
end $$;

create function crm.fail(msg text) returns text language plpgsql as $$ begin raise exception '%', msg; end $$;

create function crm.search_sql(obj text, a text, q text) returns text language plpgsql stable set search_path = '' as $$
declare w text; parts text[] := '{}'; hay text; dg text;
begin
  hay := case obj
    when 'contact' then format('concat_ws('' '', %1$s.first_name, %1$s.last_name, %1$s.email, array_to_string(%1$s.more_emails, '' ''), %1$s.phone, %1$s.job_title, %1$s.address)', a)
    when 'company' then format('concat_ws('' '', %1$s.name, %1$s.domain, %1$s.phone, %1$s.industry, %1$s.address)', a)
    when 'deal' then format('concat_ws('' '', %1$s.name, %1$s.deal_type)', a)
    else format('concat_ws('' '', %1$s.title, %1$s.description, %1$s.reasoning)', a) end;
  dg := regexp_replace(q, '\D', '', 'g');
  if obj in ('contact', 'company') and length(dg) >= 4 and q !~ '[A-Za-z]' then
    return format('strpos(regexp_replace(concat_ws('' '', %1$s.phone%3$s), ''\D'', '''', ''g''), %2$L) > 0', a, coalesce(crm.phone_key(q), dg),
      case when obj = 'contact' then format(', array_to_string(%s.more_phones, '' '')', a) else '' end);
  end if;
  foreach w in array regexp_split_to_array(btrim(q), '\s+') loop
    parts := parts || format('strpos(lower(%s), lower(%L)) > 0', hay, w);
  end loop;
  return '(' || array_to_string(parts, ' and ') || ')';
end $$;

-- One record as the outside sees it: real columns and custom fields side by side.
create function crm.flat(r jsonb) returns jsonb language sql immutable set search_path = '' as
$$ select (coalesce(r -> 'custom', '{}')) || (r - 'custom') $$;

create function crm.brief(obj text, p uuid) returns jsonb language sql stable set search_path = '' as
$$ select case when p is not null then jsonb_build_object('object', obj, 'id', p, 'title', crm.title_of(obj, p)) end $$;

create function crm.extras(obj text, r jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare i uuid := (r ->> 'id')::uuid;
begin
  case obj
  when 'contact' then return jsonb_build_object('company', (select crm.brief('company', l.company_id) from crm.links l join crm.companies c on c.id = l.company_id
      where l.contact_id = i and c.archived_at is null order by l.is_primary desc, l.created_at limit 1));
  when 'company' then return jsonb_build_object(
      'contacts', (select count(*) from crm.links l join crm.contacts c on c.id = l.contact_id where l.company_id = i and c.archived_at is null),
      'deals', (select count(*) from crm.links l join crm.deals d on d.id = l.deal_id where l.company_id = i and d.archived_at is null and d.status = 'open'));
  when 'deal' then return jsonb_build_object('stage', (select name from crm.stages where id = (r ->> 'stage_id')::uuid),
      'pipeline', (select name from crm.pipelines where id = (r ->> 'pipeline_id')::uuid),
      'company', (select crm.brief('company', l.company_id) from crm.links l where l.deal_id = i and l.company_id is not null order by l.is_primary desc, l.created_at limit 1),
      'contact', (select crm.brief('contact', l.contact_id) from crm.links l where l.deal_id = i and l.contact_id is not null order by l.is_primary desc, l.created_at limit 1));
  else return jsonb_build_object('contact', crm.brief('contact', (r ->> 'contact_id')::uuid), 'company', crm.brief('company', (r ->> 'company_id')::uuid),
      'deal', crm.brief('deal', (r ->> 'deal_id')::uuid),
      'phone', coalesce((select phone from crm.contacts where id = (r ->> 'contact_id')::uuid), (select phone from crm.companies where id = (r ->> 'company_id')::uuid)));
  end case;
end $$;

-- ---------------------------------------------------------------- reads
create function crm.r_list(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare obj text := p ->> 'object'; w text; ord text := ''; s jsonb; fs text[]; lim int := least(greatest(coalesce((p ->> 'limit')::int, 50), 1), 200);
  off int := greatest(coalesce((p ->> 'offset')::int, 0), 0); rows jsonb; total int;
begin
  if crm.tbl(obj) is null then raise exception 'unknown_object: % (use contact, company, deal or task)', coalesce(obj, 'none'); end if;
  w := case when (p ->> 'archived')::boolean then 'r.archived_at is not null and r.merged_into is null' else 'r.archived_at is null' end
    || ' and ' || crm.filter_sql(obj, 'r', p -> 'filter');
  if coalesce(btrim(p ->> 'q'), '') <> '' then w := w || ' and ' || crm.search_sql(obj, 'r', p ->> 'q'); end if;
  for s in select * from jsonb_array_elements(coalesce(p -> 'sort', '[]')) loop
    fs := crm.field_sql(obj, 'r', s ->> 'field');
    ord := ord || format('%s %s nulls last, ', case when fs[2] in ('text', 'longtext', 'email', 'url') then 'lower(' || fs[1] || ')' else fs[1] end,
      case when s ->> 'dir' = 'desc' then 'desc' else 'asc' end);
  end loop;
  if ord = '' then ord := case obj when 'contact' then 'lower(coalesce(nullif(r.first_name, ''''), r.last_name, r.email, r.phone)), lower(r.last_name), ' when 'company' then 'lower(r.name), '
      when 'task' then 'r.due_at nulls last, ' else 'r.created_at desc, ' end; end if;
  execute format('select count(*) from crm.%I r where %s', crm.tbl(obj), w) into total;
  execute format('select coalesce(jsonb_agg(crm.flat(to_jsonb(x) - ''merged_into'' - ''rn'') || jsonb_build_object(''title_'', crm.title_of(%L, x.id), ''links_'', crm.extras(%1$L, to_jsonb(x)) %s) order by x.rn), ''[]'')
    from (select r.*, row_number() over (order by %s r.id) rn from crm.%I r where %s order by rn limit %s offset %s) x',
    obj, case when obj <> 'task' then format(', ''last_activity_at'', %s', replace((crm.field_sql(obj, 'x', 'last_activity_at'))[1], '%', '%%')) else '' end,
    ord, crm.tbl(obj), w, lim, off) into rows;
  return jsonb_build_object('total', total, 'rows', rows, 'offset', off);
end $$;

create function crm.r_record(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare obj text := p ->> 'object'; i uuid := crm.live_id(p ->> 'object', p ->> 'id'); r jsonb; ls jsonb;
begin
  execute format('select to_jsonb(x) from crm.%I x where id = $1', crm.tbl(obj)) into r using i;
  if obj <> 'task' then
    execute format($q$ select coalesce(jsonb_agg(jsonb_build_object('object', o, 'id', oid, 'title', crm.title_of(o, oid), 'primary', is_primary,
        'info', case o when 'contact' then (select jsonb_build_object('email', email, 'phone', phone, 'job_title', job_title) from crm.contacts where id = oid)
          when 'company' then (select jsonb_build_object('domain', domain, 'phone', phone) from crm.companies where id = oid)
          else (select jsonb_build_object('amount', d.amount, 'currency', d.currency, 'stage', s.name, 'status', d.status, 'close_date', d.close_date)
                from crm.deals d join crm.stages s on s.id = d.stage_id where d.id = oid) end) order by is_primary desc, created_at), '[]')
      from (select l.is_primary, l.created_at, e.o, e.oid from crm.links l,
        lateral (values ('contact', l.contact_id), ('company', l.company_id), ('deal', l.deal_id)) e(o, oid)
        where l.%I = $1 and e.oid is not null and e.o <> %L) z
      where case o when 'contact' then (select archived_at is null from crm.contacts where id = oid)
        when 'company' then (select archived_at is null from crm.companies where id = oid) else (select archived_at is null from crm.deals where id = oid) end $q$, obj || '_id', obj)
      into ls using i;
  end if;
  return jsonb_build_object('object', obj, 'record', crm.flat(r - 'merged_into') || jsonb_build_object('title_', crm.title_of(obj, i), 'links_', crm.extras(obj, r)),
    'moved', i::text <> lower(p ->> 'id'), 'links', coalesce(ls, '[]'), 'segments', crm.segments_of(obj, i),
    'open_tasks', case when obj <> 'task' then crm.r_list(jsonb_build_object('object', 'task', 'limit', 50, 'filter',
      jsonb_build_object('and', jsonb_build_array(jsonb_build_object('field', obj || '_id', 'op', 'eq', 'value', i), jsonb_build_object('field', 'status', 'op', 'neq', 'value', 'completed'))))) -> 'rows' end);
end $$;

create function crm.act_json(a crm.activities) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', a.id, 'seq', a.seq, 'kind', a.kind, 'at', a.at, 'title', a.title, 'body', a.body, 'data', a.data, 'by', a.actor, 'by_kind', a.actor_kind,
    'change_id', a.change_id, 'on', (select coalesce(jsonb_agg(crm.brief(l.object, l.object_id)), '[]') from crm.activity_links l where l.activity_id = a.id)) $$;

create function crm.r_timeline(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare i uuid; lim int := least(greatest(coalesce((p ->> 'limit')::int, 50), 1), 200); r jsonb;
begin
  if p ? 'object' then i := crm.live_id(p ->> 'object', p ->> 'id'); end if;
  select coalesce(jsonb_agg(crm.act_json(x) order by x.at desc, x.seq desc), '[]') into r from (
    select a.* from crm.activities a
    where a.retracted_at is null and (i is not null or not a.data ? 'import')
      and (i is null or exists (select 1 from crm.activity_links l where l.activity_id = a.id and l.object = p ->> 'object' and l.object_id = i))
      and (p -> 'kinds' is null or jsonb_typeof(p -> 'kinds') <> 'array' or a.kind in (select jsonb_array_elements_text(p -> 'kinds')))
      and (p ->> 'before' is null or (a.at, a.seq) < ((p ->> 'before')::timestamptz, coalesce((p ->> 'before_seq')::bigint, 0)))
    order by a.at desc, a.seq desc limit lim) x;
  return jsonb_build_object('items', r, 'more', jsonb_array_length(r) = lim);
end $$;

-- Everything that happened after a cursor, oldest first: how another system keeps up.
create function crm.r_events(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  with e as (select a.* from crm.activities a where a.seq > coalesce((p ->> 'after')::bigint, 0) order by a.seq
    limit least(greatest(coalesce((p ->> 'limit')::int, 100), 1), 500))
  select jsonb_build_object('events', coalesce(jsonb_agg(crm.act_json(e) || jsonb_build_object('retracted', e.retracted_at is not null) order by e.seq), '[]'),
    'next', coalesce(max(e.seq), (p ->> 'after')::bigint, 0)) from e $$;

create function crm.r_schema(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'fields', (select jsonb_object_agg(object, fs) from (select object, jsonb_agg(jsonb_build_object('key', key, 'label', label, 'type', type, 'options', options,
        'standard', standard, 'read_only', read_only, 'created_by', created_by) order by position, key) fs from crm.fields where archived_at is null group by object) z),
    'pipelines', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'stages',
        (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'kind', s.kind) order by s.position), '[]') from crm.stages s where s.pipeline_id = p.id and s.archived_at is null))
        order by p.position, p.created_at), '[]') from crm.pipelines p where p.archived_at is null),
    'segments', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'object', object, 'kind', kind) order by lower(name)), '[]') from crm.segments where archived_at is null),
    'owners', (select coalesce(jsonb_agg(jsonb_build_object('id', user_id, 'name', name)), '[]') from crm.owners),
    'timezone', crm.setting('timezone'), 'currency', crm.setting('currency'), 'approval', crm.setting('approval'), 'bulk_limit', crm.setting('bulk_limit'), 'names', crm.setting('names')) $$;

create function crm.r_board(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare pid uuid := (p ->> 'pipeline_id')::uuid; w text; r jsonb;
begin
  if pid is null then select id into pid from crm.pipelines where archived_at is null order by position, created_at limit 1; end if;
  w := 'd.archived_at is null and ' || crm.filter_sql('deal', 'd', p -> 'filter');
  if coalesce(btrim(p ->> 'q'), '') <> '' then w := w || ' and ' || crm.search_sql('deal', 'd', p ->> 'q'); end if;
  execute format($q$ select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'kind', s.kind,
      'count', (select count(*) from crm.deals d where d.stage_id = s.id and %1$s),
      'totals', (select coalesce(jsonb_object_agg(currency, total), '{}') from (select d.currency, sum(d.amount) total from crm.deals d where d.stage_id = s.id and d.amount is not null and %1$s group by 1) t),
      'deals', (select coalesce(jsonb_agg(crm.flat(j) || jsonb_build_object('title_', j ->> 'name', 'links_', crm.extras('deal', j)) order by n), '[]')
        from (select to_jsonb(d) j, row_number() over (order by d.stage_since desc) n from crm.deals d where d.stage_id = s.id and %1$s order by d.stage_since desc limit 100) c)
      ) order by s.position) from crm.stages s where s.pipeline_id = $1 and s.archived_at is null $q$, w) into r using pid;
  return jsonb_build_object('pipeline_id', pid, 'stages', coalesce(r, '[]'));
end $$;

create function crm.r_report(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare m text := p ->> 'metric'; days int := least(greatest(coalesce((p ->> 'days')::int, 90), 1), 3650); since timestamptz := now() - make_interval(days => days);
  pid uuid := (p ->> 'pipeline_id')::uuid; r jsonb;
begin
  case m
  when 'pipeline_value' then
    select coalesce(jsonb_agg(jsonb_build_object('pipeline', x.pn, 'stage', x.sn, 'currency', x.currency, 'deals', x.n, 'value', x.v) order by x.pp, x.sp), '[]') into r
      from (select pl.name pn, pl.position pp, s.name sn, s.position sp, d.currency, count(*) n, coalesce(sum(d.amount), 0) v
        from crm.deals d join crm.stages s on s.id = d.stage_id join crm.pipelines pl on pl.id = d.pipeline_id
        where d.archived_at is null and d.status = 'open' and (pid is null or d.pipeline_id = pid) group by 1, 2, 3, 4, 5) x;
  when 'conversion' then
    select jsonb_build_object('won', count(*) filter (where status = 'won'), 'lost', count(*) filter (where status = 'lost'),
        'rate', round(count(*) filter (where status = 'won')::numeric / nullif(count(*), 0), 3)) into r
      from crm.deals where archived_at is null and status <> 'open' and closed_at >= since and (pid is null or pipeline_id = pid);
  when 'velocity' then
    select jsonb_build_object('won', count(*), 'average_days', round(avg(extract(epoch from closed_at - created_at) / 86400)::numeric, 1)) into r
      from crm.deals where archived_at is null and status = 'won' and closed_at >= since and (pid is null or pipeline_id = pid);
  when 'task_completion' then
    select jsonb_build_object('due', count(*), 'completed', count(*) filter (where status = 'completed'),
        'rate', round(count(*) filter (where status = 'completed')::numeric / nullif(count(*), 0), 3)) into r
      from crm.tasks where archived_at is null and due_at >= since and due_at <= now();
  when 'activity' then
    select coalesce(jsonb_object_agg(kind, n), '{}') into r from (select kind, count(*) n from crm.activities
      where retracted_at is null and at >= since and kind in ('note', 'call', 'email', 'meeting', 'task_completed') group by 1) x;
  else raise exception 'unknown_metric: use pipeline_value, conversion, velocity, task_completion or activity';
  end case;
  return jsonb_build_object('metric', m, 'days', days, 'result', r);
end $$;

create function crm.r_dashboard(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare t date := crm.today(); eod timestamptz := ((crm.today() + 1)::timestamp at time zone crm.tz()); att jsonb;
begin
  select coalesce(jsonb_agg(x.j order by x.c nulls last), '[]') into att from (
    select d.close_date c, jsonb_build_object('id', d.id, 'title', d.name, 'amount', d.amount, 'currency', d.currency, 'close_date', d.close_date,
      'why', case when d.close_date < t then 'past_close_date' else 'quiet' end, 'stage', s.name) j
    from crm.deals d join crm.stages s on s.id = d.stage_id
    where d.archived_at is null and d.status = 'open' and (d.close_date < t or
      greatest(d.updated_at, (select max(a.at) from crm.activity_links l join crm.activities a on a.id = l.activity_id where l.object = 'deal' and l.object_id = d.id and a.retracted_at is null)) < now() - interval '14 days')
    order by d.close_date nulls last limit 10) x;
  return jsonb_build_object('date', t,
    'tasks', crm.r_list(jsonb_build_object('object', 'task', 'limit', 20, 'filter', jsonb_build_object('and', jsonb_build_array(
        jsonb_build_object('field', 'due_at', 'op', 'lt', 'value', eod), jsonb_build_object('or', jsonb_build_array(jsonb_build_object('field', 'status', 'value', 'pending'),
          jsonb_build_object('and', jsonb_build_array(jsonb_build_object('field', 'status', 'value', 'snoozed'), jsonb_build_object('field', 'snoozed_until', 'op', 'past'))))))))),
    'overdue', (select count(*) from crm.tasks where archived_at is null and status = 'pending' and due_at < (t::timestamp at time zone crm.tz())),
    'pipeline', crm.r_report('{"metric":"pipeline_value"}') -> 'result', 'attention', att,
    'recent', crm.r_timeline('{"limit":15}') -> 'items',
    'reports', jsonb_build_object('conversion', crm.r_report('{"metric":"conversion"}') -> 'result', 'velocity', crm.r_report('{"metric":"velocity"}') -> 'result',
      'task_completion', crm.r_report('{"metric":"task_completion","days":30}') -> 'result'),
    'waiting', (select count(*) from crm.changes where status = 'pending'),
    'counts', jsonb_build_object('contacts', (select count(*) from crm.contacts where archived_at is null), 'companies', (select count(*) from crm.companies where archived_at is null)));
end $$;

create function crm.r_search(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('object', o, 'id', x ->> 'id', 'title', x ->> 'title_',
      'detail', case o when 'contact' then coalesce(x ->> 'email', x ->> 'phone') when 'company' then x ->> 'domain' when 'deal' then x -> 'links_' ->> 'stage' else x ->> 'status' end)), '[]')
  from unnest(array['contact', 'company', 'deal', 'task']) o,
    lateral jsonb_array_elements(crm.r_list(jsonb_build_object('object', o, 'q', p ->> 'q', 'limit', 6)) -> 'rows') x
  where coalesce(btrim(p ->> 'q'), '') <> '' $$;

-- Pairs that are probably the same person or company, for the owner or a bot to look at.
create function crm.r_duplicates(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  with ce as (select id, lower(e) k from crm.contacts, lateral unnest(more_emails || email) e where archived_at is null and e is not null),
  cp as (select id, crm.phone_key(e) k from crm.contacts, lateral unnest(more_phones || phone) e where archived_at is null and length(crm.phone_key(e)) >= 7),
  cn as (select id, lower(btrim(first_name)) || ' ' || lower(btrim(last_name)) k from crm.contacts where archived_at is null and first_name is not null and last_name is not null),
  pairs as (
    select 'contact' o, a.id a, b.id b, 'same email' why from ce a join ce b on a.k = b.k and a.id < b.id
    union select 'contact', a.id, b.id, 'same phone' from cp a join cp b on a.k = b.k and a.id < b.id
    union select 'contact', a.id, b.id, 'same name' from cn a join cn b on a.k = b.k and a.id < b.id
    union select 'company', a.id, b.id, 'same name' from crm.companies a join crm.companies b on lower(btrim(a.name)) = lower(btrim(b.name)) and a.id < b.id where a.archived_at is null and b.archived_at is null)
  select coalesce(jsonb_agg(jsonb_build_object('object', o, 'a', crm.brief(o, a), 'b', crm.brief(o, b), 'why', why)), '[]')
  from (select o, a, b, string_agg(distinct why, ', ') why from pairs group by 1, 2, 3 limit 100) z $$;

create function crm.change_json(c crm.changes, full_ boolean) returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'seq', c.seq, 'by', c.actor, 'by_kind', c.actor_kind, 'asked_by', c.asked_by, 'reason', c.reason, 'status', c.status,
    'waits_for', c.waits_for, 'note', c.note, 'edited', c.edited, 'undoes', c.undoes, 'source_ref', c.source_ref, 'created_at', c.created_at, 'decided_at', c.decided_at,
    'guard', c.guard, 'seen_at', c.seen_at, 'feedback', c.feedback, 'feedback_done_at', c.feedback_done_at, 'feedback_reply', c.feedback_reply, 'answers', c.answers,
    'answered_by', case when c.feedback is not null then (select x.id from crm.changes x where x.answers = c.id order by x.seq desc limit 1) end,
    'steps', jsonb_array_length(c.ops), 'ops', case when full_ then case when c.ops @> '[{"op":"import"}]' then jsonb_build_array((c.ops -> 0) - 'rows') else c.ops end end,
    'import', case when c.ops @> '[{"op":"import"}]' then jsonb_build_object('name', c.ops -> 0 -> 'name') || coalesce(c.result -> 0, '{}') end,
    'rows', case when full_ then coalesce(c.preview, crm.preview_of(c.id)) end,
    'titles', (select coalesce(jsonb_agg(distinct t), '[]') from (select coalesce(x ->> 'title', nullif(concat_ws(' ', coalesce(x -> 'after' ->> 'first_name', x -> 'before' ->> 'first_name'),
        coalesce(x -> 'after' ->> 'last_name', x -> 'before' ->> 'last_name')), ''), x -> 'after' ->> 'name', x -> 'after' ->> 'label', x -> 'after' ->> 'title', nullif(x -> 'after' ->> 'subject', '')) t
      from jsonb_array_elements(coalesce(c.preview, crm.preview_of(c.id))) x limit 5) z where t is not null)) $$;

create function crm.r_changes(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(crm.change_json(c, coalesce((p ->> 'full')::boolean, false)) order by c.seq desc), '[]')
  from (select * from crm.changes c where (p ->> 'status' is null or c.status = p ->> 'status' or (p ->> 'status' = 'open' and c.status in ('pending', 'failed')))
      and (p ->> 'by_kind' is null or c.actor_kind = p ->> 'by_kind')
      and (p ->> 'before' is null or c.seq < (p ->> 'before')::bigint)
    order by c.seq desc limit least(greatest(coalesce((p ->> 'limit')::int, 30), 1), 100)) c $$;

create function crm.read(action text, p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
begin
  p := coalesce(p, '{}');
  case action
    when 'schema' then return crm.r_schema(p);
    when 'list' then return crm.r_list(p);
    when 'record' then return crm.r_record(p);
    when 'timeline' then return crm.r_timeline(p);
    when 'events' then return crm.r_events(p);
    when 'search' then return crm.r_search(p);
    when 'board' then return crm.r_board(p);
    when 'dashboard' then return crm.r_dashboard(p);
    when 'report' then return crm.r_report(p);
    when 'duplicates' then return crm.r_duplicates(p);
    when 'segments' then return crm.r_segments(p);
    when 'segment_preview' then return crm.r_list(jsonb_build_object('object', p -> 'object', 'filter', p -> 'filter', 'limit', 10));
    when 'import_map' then return crm.guess_map(p -> 'columns');
    when 'imports' then return crm.r_imports(p);
    when 'workflows' then return crm.r_workflows(p);
    when 'templates' then return crm.r_templates(p);
    when 'booking_pages' then return crm.r_booking_pages(p);
    when 'free_times' then return crm.r_free_times(p);
    when 'emails' then return crm.r_emails(p);
    when 'email_preview' then return crm.r_email_preview(p);
    when 'workflow_estimate' then return crm.r_list(jsonb_build_object('object', p -> 'object', 'filter', p -> 'trigger' -> 'filter', 'limit', 10));
    else raise exception 'unknown_action: %', action;
  end case;
end $$;

-- ================================================================ the doors
-- Who is asking, as Supabase passes it on. Our role has no access to the auth schema.
create function crm.jwt() returns jsonb language sql stable set search_path = '' as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function crm.uid() returns uuid language sql stable set search_path = '' as $$ select nullif(crm.jwt() ->> 'sub', '')::uuid $$;

-- The one place that decides who counts as the owner. A shared sign-in with other apps, or a
-- different second step, changes this function and nothing else.
create function crm.is_owner() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from crm.owners where user_id = crm.uid())
    -- a bot signed in through OAuth carries the owner's user id; it is still a bot
    and crm.jwt() ->> 'client_id' is null
    and (crm.setting('require_second_step') <> 'true'::jsonb or coalesce(crm.jwt() ->> 'aal', '') = 'aal2') $$;

create function crm.need_owner() returns text language plpgsql stable security definer set search_path = '' as $$
begin
  if not crm.is_owner() then raise exception 'not_owner' using errcode = '42501'; end if;
  return (select name from crm.owners where user_id = crm.uid());
end $$;

-- What the sign-in screen needs before the second step is done.
create function crm_api.whoami() returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('owner', crm.is_owner(),
    'needs_second_step', exists (select 1 from crm.owners where user_id = crm.uid()) and not crm.is_owner()) $$;

create function crm_api.read(action text, args jsonb default '{}') returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform crm.need_owner();
  case action
    when 'changes' then return crm.r_changes(args);
    when 'change' then return (select crm.change_json(c, true) from crm.changes c where id = (args ->> 'id')::uuid);
    when 'bots' then return (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'can_write', can_write, 'created_at', created_at, 'last_used_at', last_used_at, 'revoked_at', revoked_at, 'paused_at', paused_at, 'paused_why', paused_why,
        'lookups_today', (select count(*) from crm.bot_log l where l.bot_id = b.id and l.at > now() - interval '1 day')) order by created_at), '[]') from crm.bots b);
    when 'news' then return crm.r_news(args);
    when 'views' then return (select coalesce(jsonb_agg(to_jsonb(v) order by v.name), '[]') from crm.views v);
    when 'settings' then return (select jsonb_object_agg(key, value) from crm.settings);
    else return crm.read(action, args);
  end case;
end $$;

-- Runs what is due. The app calls it while it is open, and every bot request does too; a timer can call it once there is one.
create function crm_api.tick() returns int language plpgsql security definer set search_path = '' set statement_timeout = '30s' as $$
begin perform crm.need_owner(); return crm.tick(); end $$;

create function crm_api.write(ops jsonb, meta jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' set statement_timeout = '30s' as $$
declare who text := crm.need_owner();
begin return crm.summary(crm.submit('owner', who, null, ops, meta - 'source_ref')); end $$;

create function crm_api.decide(id uuid, approve boolean, note text default null, ops jsonb default null) returns jsonb language plpgsql security definer set search_path = '' set statement_timeout = '30s' as $$
begin perform crm.need_owner(); return crm.summary(crm.decide(id, approve, note, ops)); end $$;

create function crm_api.undo(id uuid) returns jsonb language plpgsql security definer set search_path = '' set statement_timeout = '30s' as $$
declare who text := crm.need_owner();
begin return crm.summary(crm.undo(id, who)); end $$;

-- Screen setup and bot keys: the owner's own things, not records.
create function crm_api.manage(action text, args jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' as $$
declare tok text; v uuid; k text; j jsonb;
begin
  perform crm.need_owner();
  case action
  when 'save_view' then
    perform crm.filter_sql(args ->> 'object', 'r', args -> 'definition' -> 'filter'); -- refuse a view that cannot run
    insert into crm.views (object, name, definition, pinned) values (args ->> 'object', args ->> 'name', coalesce(args -> 'definition', '{}'), coalesce((args ->> 'pinned')::boolean, false))
      on conflict (object, name) do update set definition = excluded.definition, pinned = excluded.pinned returning id into v;
    return jsonb_build_object('id', v);
  when 'delete_view' then delete from crm.views where id = (args ->> 'id')::uuid; return '{"ok":true}';
  when 'add_bot' then
    -- shown once; only its hash is kept
    tok := 'crm_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    insert into crm.bots (name, token_hash, can_write) values (args ->> 'name', encode(sha256(convert_to(tok, 'utf8')), 'hex'), coalesce((args ->> 'can_write')::boolean, true)) returning id into v;
    return jsonb_build_object('id', v, 'key', tok);
  when 'revoke_bot' then update crm.bots set revoked_at = now() where id = (args ->> 'id')::uuid and revoked_at is null; return '{"ok":true}';
  -- the owner has seen what bots saved: one change, or everything up to a point
  when 'seen' then
    update crm.changes set seen_at = now() where seen_at is null and actor_kind = 'bot' and status = 'applied' and (id::text = args ->> 'id' or seq <= (args ->> 'up_to')::bigint);
    return '{"ok":true}';
  when 'send_back' then perform crm.send_back((args ->> 'id')::uuid, args ->> 'text'); return '{"ok":true}';
  when 'resume_bot' then update crm.bots set paused_at = null, paused_why = null, guard_from = now() where id = (args ->> 'id')::uuid; return '{"ok":true}';
  when 'set' then
    k := args ->> 'key'; j := args -> 'value';
    case k
      when 'timezone' then if not exists (select 1 from pg_catalog.pg_timezone_names where name = j #>> '{}') then raise exception 'bad_value: unknown time zone'; end if;
      when 'currency' then if coalesce(j #>> '{}', '') !~ '^[A-Z]{3}$' then raise exception 'bad_value: use a three-letter currency'; end if;
      when 'bulk_limit' then if jsonb_typeof(j) <> 'number' or (j #>> '{}')::numeric not between 0 and 1000 or (j #>> '{}')::numeric % 1 <> 0 then raise exception 'bad_value: use a whole number from 0 to 1000'; end if;
      when 'approval' then
        if jsonb_typeof(j) <> 'object' or exists (select 1 from jsonb_each(j) where key not in ('details', 'notes', 'tasks', 'links', 'structure') or value not in ('"auto"', '"ask"')) then
          raise exception 'bad_value: unknown approval setting'; end if;
      when 'names' then
        if jsonb_typeof(j) <> 'object' or exists (select 1 from jsonb_each(j) where key not in ('contact', 'company', 'deal', 'task')
            or coalesce(btrim(value ->> 'one'), '') = '' or coalesce(btrim(value ->> 'many'), '') = '' or length(value ->> 'one') > 30 or length(value ->> 'many') > 30) then
          raise exception 'bad_value: give each kind a name for one and for many, up to 30 letters'; end if;
      else raise exception 'unknown_setting: %', k;
    end case;
    update crm.settings set value = j where key = k;
    return jsonb_build_object(k, j);
  else raise exception 'unknown_action: %', action;
  end case;
end $$;

-- The bots' only door. The key is the whole identity: 244 random bits, stored as a hash.
-- There is no action here to approve, undo, make keys or change settings.
create function crm_api.bot(key text, action text, args jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' set statement_timeout = '30s' as $$
declare b crm.bots; c crm.changes; r jsonb; e text; n int; lid bigint;
begin
  select * into b from crm.bots where token_hash = encode(sha256(convert_to(coalesce(key, ''), 'utf8')), 'hex') and revoked_at is null;
  if b.id is null then raise exception 'bad_key' using errcode = '28000'; end if;
  update crm.bots set last_used_at = now() where id = b.id and (last_used_at is null or last_used_at < now() - interval '1 minute');
  insert into crm.bot_log (bot_id, action, detail) values (b.id, action, jsonb_strip_nulls(jsonb_build_object('object', args -> 'object', 'id', args -> 'id', 'metric', args -> 'metric'))) returning id into lid;
  perform crm.tick(true);
  -- a refusal is an answer, not a failed request: that way it is remembered, and a bot that keeps running into one is stopped
  begin
    r := crm.bot_action(b, action, args);
  exception when raise_exception then e := sqlerrm;
    when others then e := 'internal: something went wrong'; raise warning 'crm bot %: % %', action, sqlstate, sqlerrm;
  end;
  if e is not null then
    update crm.bot_log set error = left(e, 300) where id = lid;
    select count(*) into n from crm.bot_log l where l.bot_id = b.id and l.error is not null and l.error not like 'paused:%' and l.at > greatest(b.guard_from, now() - interval '10 minutes');
    if n >= 20 then perform crm.stop_bot(b.id, format('%s of its requests failed within ten minutes. The last answer was "%s".', n, left(e, 160))); end if;
    return jsonb_build_object('error', e);
  end if;
  if jsonb_typeof(r) = 'object' and action in ('submit', 'status', 'schema', 'dashboard') then
    select count(*) into n from crm.changes x where x.bot_id = b.id and x.feedback is not null and x.feedback_done_at is null;
    if n > 0 then r := r || jsonb_build_object('suggestions_waiting', n); end if;
    n := jsonb_array_length(crm.r_handoffs(b.id));
    if n > 0 then r := r || jsonb_build_object('handoffs_waiting', n); end if;
  end if;
  return r;
end $$;

create function crm.bot_action(b crm.bots, action text, args jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare c crm.changes;
begin
  case action
  when 'submit' then
    if not b.can_write then raise exception 'read_only: this key can only read'; end if;
    if b.paused_at is not null then raise exception 'paused: the owner''s CRM stopped you and is waiting for the owner. % Do not retry; tell the owner.', b.paused_why; end if;
    return crm.summary(crm.submit('bot', b.name, b.id, args -> 'ops', args - 'ops'));
  when 'status' then
    select * into c from crm.changes where bot_id = b.id and (id::text = args ->> 'review_id' or source_ref = args ->> 'source_ref');
    if c.id is null then raise exception 'not_found: you have no change with that id'; end if;
    return crm.summary(c);
  when 'feedback' then
    if args ->> 'review_id' is not null then perform crm.answer_feedback(b.id, args ->> 'review_id', args ->> 'reply'); end if;
    return crm.r_feedback(b.id);
  when 'handoffs' then
    if args ->> 'id' is not null then perform crm.finish_handoff(b, args ->> 'id', args ->> 'reply'); end if;
    return crm.r_handoffs(b.id);
  when 'withdraw' then
    update crm.changes set status = 'withdrawn', decided_at = now() where bot_id = b.id and id::text = args ->> 'review_id' and status = 'pending' returning * into c;
    if c.id is null then raise exception 'not_found: you have no waiting change with that id'; end if;
    return crm.summary(c);
  else
    if args ->> 'limit' is not null and (args ->> 'limit')::int > 100 and action <> 'events' then args := args || '{"limit":100}'; end if;
    return crm.read(action, args);
  end case;
end $$;

-- Functions are callable by everyone unless told otherwise, so tell them.
revoke all on all functions in schema crm from public;
revoke all on all functions in schema crm_api from public;
grant execute on function crm_api.whoami(), crm_api.read(text, jsonb), crm_api.write(jsonb, jsonb), crm_api.decide(uuid, boolean, text, jsonb),
  crm_api.undo(uuid), crm_api.manage(text, jsonb), crm_api.tick() to authenticated;
grant execute on function crm_api.bot(text, text, jsonb) to anon, authenticated;
