-- Other dates that matter to a contact, and pipelines for things that are not sales.
-- As before, what earlier files made is wrapped, not edited: x_2 is the version before this file.

-- ================================================================ dates
create table crm.dates (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid not null references crm.contacts(id),
  what text not null check (length(what) between 1 and 60),
  on_date date not null,
  yearly boolean not null default true,
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create unique index dates_once on crm.dates (contact_id, lower(what)) where archived_at is null;
alter table crm.dates enable row level security;
alter table crm.dates force row level security;
create policy ours on crm.dates to crm_migrator using (true) with check (true);
revoke all on crm.dates from public, anon, authenticated;
create trigger a_log after insert or update or delete on crm.dates for each row execute function crm.log_row();

create function crm.date_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare c uuid := crm.live_id('contact', crm.ref(refs, op ->> 'contact')); w text := btrim(op ->> 'what'); d crm.dates; was date; day date; y boolean := coalesce((op ->> 'yearly')::boolean, true);
begin
  if coalesce(w, '') = '' or length(w) > 60 then raise exception 'bad_value: say in "what" which date it is, such as "Wedding anniversary"'; end if;
  select * into d from crm.dates x where x.contact_id = c and lower(x.what) = lower(w) and x.archived_at is null;
  was := d.on_date;
  if op ->> 'op' = 'remove_date' then
    if d.id is null then raise exception 'not_found: that contact has no date called "%"', w; end if;
    update crm.dates set archived_at = now() where id = d.id;
  else
    begin
      if op ->> 'on' !~ '^\d{4}-\d\d-\d\d$' then raise exception using errcode = '22007'; end if;
      day := (op ->> 'on')::date;
    exception when others then day := null; end;
    if day is null then raise exception 'bad_value: give "on" as a date, like 2014-06-12'; end if;
    if d.id is null then
      insert into crm.dates (contact_id, what, on_date, yearly, created_by) values (c, w, day, y, crm.actor()) returning * into d;
    else
      update crm.dates set what = w, on_date = day, yearly = y where id = d.id;
    end if;
  end if;
  if was is distinct from day then
    perform crm.add_activity('updated', crm.title_of('contact', c), null, jsonb_build_object('changes', jsonb_build_array(jsonb_build_object('field', 'date', 'label', w, 'from', was, 'to', day))),
      jsonb_build_array(jsonb_build_object('object', 'contact', 'id', c)));
  end if;
  return jsonb_build_object('date', d.id);
end $$;

-- What comes up: the next time round for a yearly date (February 29 is kept on the 28th in other years), the day itself for one that happens once.
create function crm.coming_dates(days int) returns jsonb language sql stable set search_path = '' as $$
  with d as (select x.id, x.contact_id, x.what, x.on_date, x.yearly, c.phone, case when x.yearly then greatest(extract(year from crm.today())::int - extract(year from x.on_date)::int, 0) else 0 end n
      from crm.dates x join crm.contacts c on c.id = x.contact_id where x.archived_at is null and c.archived_at is null),
  e as (select *, n + case when yearly and (on_date + make_interval(years => n))::date < crm.today() then 1 else 0 end years from d),
  f as (select *, (on_date + make_interval(years => years))::date as day from e)
  select coalesce(jsonb_agg(jsonb_build_object('id', contact_id, 'title', crm.title_of('contact', contact_id), 'phone', phone, 'what', what, 'on', day, 'years', years) order by day, id), '[]')
    from f where day between crm.today() and crm.today() + days $$;

alter function crm.r_touch(jsonb) rename to r_touch_2;
create function crm.r_touch(p jsonb) returns jsonb language sql stable set search_path = '' as $$ select crm.r_touch_2(p) || jsonb_build_object('dates', crm.coming_dates(coalesce((p ->> 'days')::int, 14))) $$;

alter function crm.r_record(jsonb) rename to r_record_2;
create function crm.r_record(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare r jsonb := crm.r_record_2(p);
begin
  if p ->> 'object' = 'contact' then
    r := r || jsonb_build_object('dates', (select coalesce(jsonb_agg(jsonb_build_object('what', what, 'on', on_date, 'yearly', yearly) order by on_date, id), '[]')
      from crm.dates where contact_id = (r -> 'record' ->> 'id')::uuid and archived_at is null));
  end if;
  return r;
end $$;

-- ================================================================ pipelines that are not sales
-- They still have stages that end well (kind won) and that don't (kind lost). They are left out of the money and the sales reports.
alter table crm.pipelines add column sales boolean not null default true, add column item text check (length(item) between 1 and 30);
comment on column crm.pipelines.item is 'What one thing in it is called on screen, such as Project. Empty: the usual word for a deal.';

create function crm.plain_stages(stages jsonb) returns jsonb language plpgsql immutable set search_path = '' as $$
declare r jsonb;
begin
  select jsonb_agg(case when jsonb_typeof(x) = 'object' then x else jsonb_build_object('name', x, 'kind',
      case when lower(x #>> '{}') in ('done', 'finished', 'completed', 'won') then 'won' when lower(x #>> '{}') in ('dropped', 'stopped', 'cancelled', 'canceled', 'lost') then 'lost' else 'open' end) end order by n)
    into r from jsonb_array_elements(coalesce(stages, '["Idea","Under way"]')) with ordinality z(x, n);
  if not r @> '[{"kind":"won"}]' then r := r || '[{"name":"Done","kind":"won"}]'; end if;
  if not r @> '[{"kind":"lost"}]' then r := r || '[{"name":"Dropped","kind":"lost"}]'; end if;
  return r;
end $$;

create function crm.pipeline_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare s boolean := (op ->> 'sales')::boolean; w text := nullif(btrim(op ->> 'item'), ''); r jsonb;
begin
  if length(w) > 30 then raise exception 'bad_value: "item" is one word for what is in it, such as Project, up to 30 letters'; end if;
  if op ->> 'op' = 'create_pipeline' and s is false then op := op || jsonb_build_object('stages', crm.plain_stages(op -> 'stages')); end if;
  r := crm.run_op_2(op, refs);
  if op ? 'sales' or op ? 'item' then
    update crm.pipelines set sales = coalesce(s, sales), item = case when op ? 'item' then w else item end where id = (r ->> 'id')::uuid;
  end if;
  return r;
end $$;

alter function crm.r_schema(jsonb) rename to r_schema_2;
create function crm.r_schema(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  with s as (select crm.r_schema_2(p) j)
  select j || jsonb_build_object('pipelines', (select coalesce(jsonb_agg(x || (select jsonb_build_object('sales', pl.sales, 'item', pl.item) from crm.pipelines pl where pl.id = (x ->> 'id')::uuid) order by n), '[]')
    from jsonb_array_elements(j -> 'pipelines') with ordinality z(x, n))) from s $$;

-- The three sales reports count only sales pipelines, unless one pipeline is asked for by name.
alter function crm.r_report(jsonb) rename to r_report_2;
create function crm.r_report(p jsonb) returns jsonb language plpgsql stable set search_path = '' as $$
declare m text := p ->> 'metric'; days int := least(greatest(coalesce((p ->> 'days')::int, 90), 1), 3650); since timestamptz := now() - make_interval(days => days); r jsonb;
begin
  if p ->> 'pipeline_id' is not null or m is null or m not in ('pipeline_value', 'conversion', 'velocity') then return crm.r_report_2(p); end if;
  if m = 'pipeline_value' then
    select coalesce(jsonb_agg(jsonb_build_object('pipeline', x.pn, 'stage', x.sn, 'currency', x.currency, 'deals', x.n, 'value', x.v) order by x.pp, x.sp), '[]') into r
      from (select pl.name pn, pl.position pp, s.name sn, s.position sp, d.currency, count(*) n, coalesce(sum(d.amount), 0) v
        from crm.deals d join crm.stages s on s.id = d.stage_id join crm.pipelines pl on pl.id = d.pipeline_id
        where d.archived_at is null and d.status = 'open' and pl.sales group by 1, 2, 3, 4, 5) x;
  else
    select case m when 'conversion' then jsonb_build_object('won', count(*) filter (where d.status = 'won'), 'lost', count(*) filter (where d.status = 'lost'),
        'rate', round(count(*) filter (where d.status = 'won')::numeric / nullif(count(*), 0), 3))
      else jsonb_build_object('won', count(*) filter (where d.status = 'won'), 'average_days', round(avg(extract(epoch from d.closed_at - d.created_at) / 86400) filter (where d.status = 'won')::numeric, 1)) end into r
      from crm.deals d join crm.pipelines pl on pl.id = d.pipeline_id where d.archived_at is null and d.status <> 'open' and d.closed_at >= since and pl.sales;
  end if;
  return jsonb_build_object('metric', m, 'days', days, 'result', r);
end $$;

alter function crm.r_dashboard(jsonb) rename to r_dashboard_2;
create function crm.r_dashboard(p jsonb) returns jsonb language sql stable set search_path = '' as $$
  select crm.r_dashboard_2(p) || jsonb_build_object('other_pipelines', (select coalesce(jsonb_agg(jsonb_build_object('pipeline', x.pn, 'stage', x.sn, 'deals', x.n) order by x.pp, x.sp), '[]')
    from (select pl.name pn, pl.position pp, s.name sn, s.position sp, count(*) n from crm.deals d join crm.stages s on s.id = d.stage_id join crm.pipelines pl on pl.id = d.pipeline_id
      where d.archived_at is null and d.status = 'open' and not pl.sales group by 1, 2, 3, 4) x)) $$;

-- ================================================================ both, as operations
alter function crm.op_class(jsonb) rename to op_class_2;
create function crm.op_class(op jsonb) returns text language sql immutable set search_path = '' as $$
  select case when op ->> 'op' in ('set_date', 'remove_date') then 'details' else crm.op_class_2(op) end $$;

alter function crm.run_op(jsonb, jsonb) rename to run_op_2;
create function crm.run_op(op jsonb, refs jsonb) returns jsonb language plpgsql set search_path = '' as $$
declare r jsonb; keep uuid; lose uuid;
begin
  if op ->> 'op' in ('set_date', 'remove_date') then return crm.date_op(op, refs); end if;
  if op ->> 'op' in ('create_pipeline', 'update_pipeline') then return crm.pipeline_op(op, refs); end if;
  if op ->> 'op' = 'merge' and op ->> 'object' = 'contact' then keep := crm.live_id('contact', op ->> 'keep'); lose := crm.live_id('contact', op ->> 'lose'); end if;
  r := crm.run_op_2(op, refs);
  if lose is not null then -- the one that stays keeps its own date where both have one
    update crm.dates d set archived_at = now() where d.contact_id = lose and d.archived_at is null and exists (select 1 from crm.dates x where x.contact_id = keep and x.archived_at is null and lower(x.what) = lower(d.what));
    update crm.dates set contact_id = keep where contact_id = lose and archived_at is null;
  end if;
  return r;
end $$;

revoke all on all functions in schema crm from public;
