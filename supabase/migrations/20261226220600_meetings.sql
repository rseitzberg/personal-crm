-- Meetings and booking pages. A meeting is a task of the type "meeting", with a length and a place, so that
-- reminders, workflows, finishing it with notes, and bots all work with it.
-- A booking page lets anyone with its address pick a free time. Only the owner can open one to the public.

create function crm.check_page(p crm.booking_pages) returns void language plpgsql stable set search_path = '' as $$
declare h jsonb;
begin
  if jsonb_typeof(p.hours) <> 'array' or jsonb_array_length(p.hours) not between 1 and 30 then raise exception 'bad_value: hours must be a list like [{"day":1,"from":"09:00","to":"17:00"}], where 1 is Monday'; end if;
  for h in select * from jsonb_array_elements(p.hours) loop
    if coalesce(h ->> 'day', '') !~ '^[1-7]$' or coalesce(h ->> 'from', '') !~ '^([01]\d|2[0-3]):[0-5]\d$' or coalesce(h ->> 'to', '') !~ '^(([01]\d|2[0-3]):[0-5]\d|24:00)$' or h ->> 'from' >= h ->> 'to' then
      raise exception 'bad_value: hours need a day from 1 (Monday) to 7, and times such as "from":"09:00","to":"17:00"'; end if;
  end loop;
end $$;

create function crm.find_page(p text) returns crm.booking_pages language plpgsql stable set search_path = '' as $$
declare b crm.booking_pages;
begin
  select * into b from crm.booking_pages x where x.archived_at is null and (x.id::text = lower(p) or x.slug = lower(btrim(p))) order by (x.id::text = lower(p)) desc limit 1;
  if b.id is null then raise exception 'not_found: no booking page "%"', coalesce(p, ''); end if;
  return b;
end $$;

create function crm.page_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare what text := op ->> 'op'; b crm.booking_pages; vals jsonb := op - array['op', 'id', 'ref'];
begin
  if exists (select 1 from jsonb_object_keys(vals) k where k not in ('name', 'slug', 'minutes', 'hours', 'notice_hours', 'days_ahead', 'gap', 'place', 'intro')) then
    raise exception 'unknown_field: a booking page has name, slug, minutes, hours, notice_hours, days_ahead, gap, place and intro'; end if;
  if vals ? 'slug' then vals := vals || jsonb_build_object('slug', lower(btrim(vals ->> 'slug'))); end if;
  if what = 'create_booking_page' then
    insert into crm.booking_pages (name, slug, minutes, hours, notice_hours, days_ahead, gap, place, intro, created_by)
      select btrim(v.name), v.slug, coalesce(v.minutes, 30), coalesce(v.hours, '[]'), coalesce(v.notice_hours, 4), coalesce(v.days_ahead, 30), coalesce(v.gap, 0), v.place, v.intro, crm.actor()
      from jsonb_populate_record(null::crm.booking_pages, vals) v returning * into b;
    perform crm.check_page(b);
    return jsonb_build_object('booking_page', b.id, 'id', b.id, 'state', b.state);
  end if;
  b := crm.find_page(crm.ref(refs, op ->> 'id'));
  case what
  when 'update_booking_page' then
    -- what the public sees, and what the owner is asked to open, only the owner changes
    if crm.actor_kind() <> 'owner' and (b.state = 'open' or exists (select 1 from crm.changes c, jsonb_array_elements(c.ops) o where c.status in ('pending', 'failed') and c.id::text <> coalesce(current_setting('crm.change_id', true), '')
        and o ->> 'op' = 'open_booking_page' and lower(btrim(o ->> 'id')) in (b.id::text, b.slug))) then
      raise exception 'locked: this page is open, or the owner is deciding whether to open it. Close it or withdraw that change first'; end if;
    update crm.booking_pages x set (name, slug, minutes, hours, notice_hours, days_ahead, gap, place, intro) =
      (select btrim(v.name), v.slug, v.minutes, v.hours, v.notice_hours, v.days_ahead, v.gap, v.place, v.intro from jsonb_populate_record(b, vals) v) where x.id = b.id returning * into b;
    perform crm.check_page(b);
  when 'open_booking_page' then perform crm.check_page(b); update crm.booking_pages set state = 'open' where id = b.id returning * into b;
  when 'close_booking_page' then update crm.booking_pages set state = 'closed' where id = b.id returning * into b;
  when 'archive_booking_page' then update crm.booking_pages set archived_at = now(), state = 'closed' where id = b.id returning * into b;
  end case;
  return jsonb_build_object('booking_page', b.id, 'id', b.id, 'state', b.state);
end $$;

-- Free starting times on a page, from a day on. Meetings that are planned block their time, and the gap around it.
create function crm.free_times(b crm.booking_pages, p_from date, p_days int) returns setof timestamptz language sql stable set search_path = '' as $$
  with slot as (
    select distinct (d.day + (h ->> 'from')::time + make_interval(mins => k * b.minutes)) at time zone crm.tz() at
    from generate_series(greatest(coalesce(p_from, crm.today()), crm.today())::timestamp, least(greatest(coalesce(p_from, crm.today()), crm.today()) + p_days - 1, crm.today() + b.days_ahead)::timestamp, interval '1 day') d(day)
      cross join jsonb_array_elements(b.hours) h
      cross join generate_series(0, 1440 / b.minutes) k
    where (h ->> 'day')::int = extract(isodow from d.day) and (h ->> 'from')::interval + make_interval(mins => (k + 1) * b.minutes) <= (h ->> 'to')::interval)
  select s.at from slot s where s.at >= now() + make_interval(hours => b.notice_hours)
    and not exists (select 1 from crm.tasks t where t.task_type = 'meeting' and t.status <> 'completed' and t.archived_at is null
      and t.due_at < s.at + make_interval(mins => b.minutes + b.gap) and t.due_at + make_interval(mins => coalesce(t.minutes, 30) + b.gap) > s.at)
  order by 1 $$;

create function crm.r_booking_pages(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(b) - 'archived_at' || jsonb_build_object('booked', (select count(*) from crm.changes c where c.actor_kind = 'system' and c.actor = 'Booking page: ' || b.name and c.status = 'applied')) order by lower(b.name)), '[]')
  from crm.booking_pages b where b.archived_at is null and (p ->> 'id' is null or b.id::text = p ->> 'id') $$;

create function crm.r_free_times(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(t), '[]') from crm.free_times(crm.find_page(p ->> 'id'), (p ->> 'from')::date, least(greatest(coalesce((p ->> 'days')::int, 14), 1), 31)) t $$;

-- The public's only door. It shows free times and takes a booking; it never says whether it knows someone.
create function crm.book(p_slug text, action text, args jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare b crm.booking_pages; at_ timestamptz; who text := btrim(regexp_replace(coalesce(args ->> 'name', ''), '\s+', ' ', 'g')); em text := lower(btrim(coalesce(args ->> 'email', ''))); ph text := nullif(btrim(args ->> 'phone'), '');
  note text := nullif(btrim(args ->> 'note'), ''); actor text; cid uuid; ops jsonb := '[]'; c crm.changes;
begin
  select * into b from crm.booking_pages x where x.slug = lower(p_slug) and x.state = 'open' and x.archived_at is null;
  if b.id is null then raise exception 'not_found: this booking page is closed'; end if;
  if action = 'page' then
    return jsonb_build_object('name', b.name, 'intro', b.intro, 'minutes', b.minutes, 'last_day', crm.today() + b.days_ahead, 'today', crm.today(),
      'times', (select coalesce(jsonb_agg(t), '[]') from crm.free_times(b, (args ->> 'from')::date, 14) t));
  elsif action <> 'book' then raise exception 'unknown_action: %', action; end if;

  if length(who) not between 1 and 100 or who ~ '^\$' then raise exception 'bad_value: enter your name'; end if;
  if length(em) > 200 or em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'bad_value: enter your email address'; end if;
  if length(ph) > 40 or ph !~ '^[0-9+() .x-]+$' then raise exception 'bad_value: enter a phone number, or leave it empty'; end if;
  if length(note) > 1000 then raise exception 'bad_value: keep the note under 1,000 letters'; end if;
  at_ := (args ->> 'at')::timestamptz; actor := 'Booking page: ' || b.name;
  perform pg_advisory_xact_lock(hashtext('crm.booking')); -- two people cannot take the same time
  if at_ is null or not exists (select 1 from crm.free_times(b, (at_ at time zone crm.tz())::date, 1) t where t = at_) then raise exception 'taken: that time is no longer free. Pick another one'; end if;
  if (select count(*) from crm.changes x where x.actor_kind = 'system' and x.actor like 'Booking page: %' and x.created_at > now() - interval '1 hour') >= 20
     or (select count(*) from crm.tasks t join crm.contacts k on k.id = t.contact_id where t.source_agent like 'Booking page: %' and t.status = 'pending' and t.archived_at is null and t.due_at > now() and k.email = em) >= 3 then
    raise exception 'busy: no more bookings can be made right now. Try again later'; end if;

  -- a stranger never changes what is known about someone: what they typed goes in the meeting's details
  select k.id into cid from crm.contacts k where k.archived_at is null and (k.email = em or k.more_emails @> array[em]) order by (k.email = em) desc, k.created_at limit 1;
  if cid is null then ops := jsonb_build_array(jsonb_build_object('op', 'create', 'object', 'contact', 'ref', 'who', 'values', jsonb_strip_nulls(jsonb_build_object(
      'first_name', split_part(who, ' ', 1), 'last_name', nullif(btrim(substr(who, length(split_part(who, ' ', 1)) + 1)), ''), 'email', em, 'phone', ph, 'source', 'Booking page')))); end if;
  ops := ops || jsonb_build_array(jsonb_build_object('op', 'create', 'object', 'task', 'values', jsonb_strip_nulls(jsonb_build_object('title', b.name || ' with ' || who, 'task_type', 'meeting', 'due_at', at_, 'minutes', b.minutes, 'place', b.place,
    'contact_id', coalesce(cid::text, '$who'), 'source_agent', actor, 'description', concat_ws(E'\n', 'Booked by ' || who, em, ph, note)))));
  c := crm.submit('system', actor, null, ops, jsonb_build_object('reason', 'Booked on the page "' || b.name || '"'));
  return jsonb_build_object('ok', true, 'at', at_, 'minutes', b.minutes, 'name', b.name, 'place', b.place);
end $$;

create function crm_api.book(slug text, action text, args jsonb default '{}') returns jsonb language plpgsql security definer set search_path = '' set statement_timeout = '10s' as $$
begin
  return crm.book(slug, action, coalesce(args, '{}'));
exception when raise_exception then raise;
  when others then raise warning 'crm booking: % %', sqlstate, sqlerrm; raise exception 'internal: that did not work. Try again';
end $$;

-- Functions are callable by everyone unless told otherwise, so tell them, for all files so far.
revoke all on all functions in schema crm from public;
revoke all on all functions in schema crm_api from public;
grant execute on function crm_api.book(text, text, jsonb) to anon, authenticated;
