-- Email templates, and emails to one person or many. The CRM does not send anything by itself yet.
-- An email is a draft until the owner approves it. Approving fixes who gets it and the exact text for each person;
-- then the owner sends each one from their own mail app and it goes on that person's timeline.

create function crm.check_email(subject text, body text, preview text default null) returns void language plpgsql stable set search_path = '' as $$
begin
  if subject ~ '[\r\n]' then raise exception 'bad_value: a subject is one line'; end if;
  if length(subject) > 500 or length(preview) > 500 or length(body) > 50000 then raise exception 'bad_value: that text is too long'; end if;
  perform crm.fill(subject, 'contact'), crm.fill(body, 'contact'), crm.fill(preview, 'contact');
end $$;

create function crm.find_template(p text) returns crm.templates language plpgsql stable set search_path = '' as $$
declare t crm.templates;
begin
  select * into t from crm.templates x where x.archived_at is null and (x.id::text = lower(p) or lower(x.name) = lower(btrim(p))) order by (x.id::text = lower(p)) desc limit 1;
  if t.id is null then raise exception 'not_found: no template "%"', coalesce(p, ''); end if;
  return t;
end $$;

-- Everyone an email is for, and why some of them do not get it.
create function crm.email_who(people uuid[], segs uuid[]) returns table (contact_id uuid, title text, address text, why text) language plpgsql stable set search_path = '' as $$
declare s uuid; more uuid[]; ids uuid[]; one boolean := cardinality(people) = 1 and cardinality(segs) = 0;
begin
  people := array(select crm.live_id('contact', x::text) from unnest(people) x); ids := people; -- follows a merge
  foreach s in array segs loop
    execute format('select array_agg(r.id) from crm.contacts r where r.archived_at is null and %s', crm.segment_sql('contact', 'r', s::text, 0)) into more;
    ids := ids || coalesce(more, '{}');
  end loop;
  return query select c.id, crm.title_of('contact', c.id), c.email,
      case when c.email is null then 'no_address' when c.no_group_email and not one then 'opted_out'
        when row_number() over (partition by c.email, coalesce(c.no_group_email, false) and not one order by (c.id = any (people)) desc, c.created_at, c.id) > 1 then 'same_address' end
    from crm.contacts c where c.id = any (ids) and c.archived_at is null order by 2, 1;
end $$;

create function crm.email_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare what text := op ->> 'op'; t crm.templates; e crm.emails; q crm.email_people; p uuid[]; s uuid[]; n int; pid uuid;
begin
  if what = 'create_template' then
    perform crm.check_email(op ->> 'subject', op ->> 'body');
    insert into crm.templates (name, subject, body, created_by) values (btrim(op ->> 'name'), coalesce(btrim(op ->> 'subject'), ''), coalesce(op ->> 'body', ''), crm.actor()) returning * into t;
    return jsonb_build_object('template', t.id, 'id', t.id);
  elsif what in ('update_template', 'archive_template') then
    t := crm.find_template(crm.ref(refs, op ->> 'id'));
    if what = 'archive_template' then update crm.templates set archived_at = now() where id = t.id;
    else
      perform crm.check_email(op ->> 'subject', op ->> 'body');
      update crm.templates set name = coalesce(btrim(op ->> 'name'), name), subject = coalesce(btrim(op ->> 'subject'), subject), body = coalesce(op ->> 'body', body) where id = t.id;
    end if;
    return jsonb_build_object('template', t.id, 'id', t.id);
  end if;

  if op ? 'to' then
    if jsonb_typeof(op -> 'to') <> 'array' then raise exception 'bad_value: "to" must be a list of contact ids'; end if;
    p := array(select crm.live_id('contact', crm.ref(refs, x)) i from jsonb_array_elements_text(op -> 'to') with ordinality z(x, nr) group by 1 order by min(z.nr));
  end if;
  if op ? 'segments' then
    if jsonb_typeof(op -> 'segments') <> 'array' then raise exception 'bad_value: "segments" must be a list'; end if;
    s := array(select distinct (crm.find_segment(crm.ref(refs, x))).id from jsonb_array_elements_text(op -> 'segments') x);
    if exists (select 1 from crm.segments x where x.id = any (s) and x.object <> 'contact') then raise exception 'bad_value: an email goes to a segment of contacts'; end if;
  end if;
  if nullif(btrim(op ->> 'reply_to'), '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'bad_value: reply_to must be an email address'; end if;
  perform crm.check_email(op ->> 'subject', op ->> 'body', op ->> 'preview_text');

  if what = 'create_email' then
    if op ->> 'template' is not null then t := crm.find_template(crm.ref(refs, op ->> 'template')); end if;
    insert into crm.emails (subject, body, preview_text, sender_name, reply_to, people, segments, created_by)
      values (coalesce(btrim(op ->> 'subject'), t.subject, ''), coalesce(op ->> 'body', t.body, ''), op ->> 'preview_text', op ->> 'sender_name', nullif(btrim(op ->> 'reply_to'), ''), coalesce(p, '{}'), coalesce(s, '{}'), crm.actor()) returning * into e;
    return jsonb_build_object('email', e.id, 'id', e.id, 'state', e.state);
  end if;

  select * into e from crm.emails x where x.archived_at is null and x.id::text = lower(crm.ref(refs, op ->> 'id')) for update;
  if e.id is null then raise exception 'not_found: no such email'; end if;
  case what
  when 'update_email' then
    if e.state <> 'draft' then raise exception 'locked: this email was approved. Undo the approval to change it'; end if;
    -- what the owner is asked to approve must be what they see
    if crm.actor_kind() <> 'owner' and exists (select 1 from crm.changes c, jsonb_array_elements(c.ops) o where c.status in ('pending', 'failed') and c.id::text <> coalesce(current_setting('crm.change_id', true), '')
        and o ->> 'op' = 'approve_email' and lower(btrim(o ->> 'id')) = e.id::text) then
      raise exception 'locked: the owner is deciding about this email. Withdraw that change first'; end if;
    update crm.emails set subject = coalesce(btrim(op ->> 'subject'), subject), body = coalesce(op ->> 'body', body), preview_text = case when op ? 'preview_text' then op ->> 'preview_text' else preview_text end,
      sender_name = case when op ? 'sender_name' then op ->> 'sender_name' else sender_name end, reply_to = case when op ? 'reply_to' then nullif(btrim(op ->> 'reply_to'), '') else reply_to end,
      people = coalesce(p, people), segments = coalesce(s, segments) where id = e.id;
  when 'approve_email' then
    if e.state <> 'draft' then raise exception 'already_decided: this email was approved before'; end if;
    if btrim(e.subject) = '' or btrim(e.body) = '' then raise exception 'bad_value: an email needs a subject and a text'; end if;
    select count(*) into n from crm.email_who(e.people, e.segments) w where w.why is null;
    if n = 0 then raise exception 'bad_value: nobody would get this email'; end if;
    if n > 2000 then raise exception 'too_many: at most 2000 people in one email'; end if;
    insert into crm.email_people (email_id, contact_id, address, subject, body)
      select e.id, w.contact_id, w.address, crm.fill(e.subject, 'contact', w.contact_id), crm.fill(e.body, 'contact', w.contact_id) from crm.email_who(e.people, e.segments) w where w.why is null;
    update crm.emails set state = 'ready', approved_at = now() where id = e.id;
    return jsonb_build_object('email', e.id, 'id', e.id, 'state', 'ready', 'people', n);
  when 'mark_sent' then
    pid := crm.live_id('contact', crm.ref(refs, op ->> 'contact'));
    select * into q from crm.email_people x where x.email_id = e.id and crm.live_id('contact', x.contact_id::text) = pid and x.state = 'waiting' limit 1 for update;
    if q.id is null then raise exception 'not_found: that person is not waiting for this email'; end if;
    update crm.email_people set state = case when (op ->> 'skip')::boolean then 'skipped' else 'sent' end, at = now() where id = q.id;
    if (op ->> 'skip')::boolean is not true then
      perform crm.add_activity('email', q.subject, q.body, jsonb_build_object('direction', 'out', 'email_id', e.id), jsonb_build_array(jsonb_build_object('object', 'contact', 'id', pid)));
    end if;
  when 'archive_email' then update crm.emails set archived_at = now() where id = e.id;
  end case;
  return jsonb_build_object('email', e.id, 'id', e.id);
end $$;

-- ---------------------------------------------------------------- reading
create function crm.r_templates(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(t) - 'archived_at' order by lower(t.name)), '[]') from crm.templates t where t.archived_at is null and (p ->> 'id' is null or t.id::text = p ->> 'id') $$;

create function crm.r_emails(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'subject', e.subject, 'preview_text', e.preview_text, 'body', e.body, 'sender_name', e.sender_name, 'reply_to', e.reply_to, 'state', e.state, 'approved_at', e.approved_at, 'created_by', e.created_by, 'created_at', e.created_at,
      'to', (select coalesce(jsonb_agg(jsonb_build_object('id', x, 'title', crm.title_of('contact', x))), '[]') from unnest(e.people) x),
      'segments', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name)), '[]') from crm.segments s where s.id = any (e.segments)),
      'counts', (select jsonb_build_object('waiting', count(*) filter (where q.state = 'waiting'), 'sent', count(*) filter (where q.state = 'sent'), 'skipped', count(*) filter (where q.state = 'skipped')) from crm.email_people q where q.email_id = e.id),
      'people', case when p ->> 'id' is not null then (select coalesce(jsonb_agg(jsonb_build_object('contact_id', q.contact_id, 'title', q.title, 'address', q.address, 'subject', q.subject, 'body', q.body, 'state', q.state, 'at', q.at)), '[]')
        from (select x.*, crm.title_of('contact', x.contact_id) title from crm.email_people x where x.email_id = e.id order by x.state <> 'waiting', x.at desc, 9 limit 100) q) end) order by e.created_at desc), '[]')
  from (select * from crm.emails x where x.archived_at is null and (p ->> 'id' is null or x.id::text = p ->> 'id') order by x.created_at desc limit 100) e $$;

-- Who would get it and what each would read. Takes a saved draft's id, or the parts of one not saved yet.
create function crm.r_email_preview(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare e crm.emails; subj text; bod text; ppl uuid[]; segs uuid[]; lim int := least(greatest(coalesce((p ->> 'limit')::int, 5), 1), 50); off int := greatest(coalesce((p ->> 'offset')::int, 0), 0);
begin
  if p ->> 'id' is not null then
    select * into e from crm.emails x where x.id::text = lower(p ->> 'id') and x.archived_at is null;
    if e.id is null then raise exception 'not_found: no such email'; end if;
  end if;
  subj := coalesce(p ->> 'subject', e.subject, ''); bod := coalesce(p ->> 'body', e.body, '');
  ppl := coalesce(case when p ? 'to' then array(select crm.live_id('contact', x) from jsonb_array_elements_text(p -> 'to') x) end, e.people, '{}');
  segs := coalesce(case when p ? 'segments' then array(select (crm.find_segment(x)).id from jsonb_array_elements_text(p -> 'segments') x) end, e.segments, '{}');
  perform crm.check_email(subj, bod);
  return (with w as materialized (select * from crm.email_who(ppl, segs))
    select jsonb_build_object('total', (select count(*) from w where why is null),
      'left_out', (select coalesce(jsonb_agg(jsonb_build_object('contact_id', x.contact_id, 'title', x.title, 'why', x.why)), '[]') from (select * from w where why is not null limit 50) x), 'left_out_total', (select count(*) from w where why is not null),
      'people', (select coalesce(jsonb_agg(jsonb_build_object('contact_id', x.contact_id, 'title', x.title, 'address', x.address, 'subject', crm.fill(subj, 'contact', x.contact_id), 'body', crm.fill(bod, 'contact', x.contact_id))), '[]')
        from (select * from w where why is null order by title, contact_id limit lim offset off) x)));
end $$;
