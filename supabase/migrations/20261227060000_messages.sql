-- Text messages and social media messages, beside notes, calls, emails and meetings.
-- The list of these kinds was written out in every function that needs it. It now lives in two small functions.

alter table crm.activities drop constraint activities_kind_check;
alter table crm.activities add constraint activities_kind_check check (kind in ('created', 'updated', 'stage_changed', 'archived', 'restored', 'merged',
  'linked', 'unlinked', 'note', 'call', 'email', 'meeting', 'text', 'social', 'broadcast', 'task_created', 'task_completed', 'imported'));

-- What someone writes down, as opposed to what the CRM records by itself.
create function crm.said() returns text[] language sql immutable set search_path = '' as $$ select array['note', 'call', 'email', 'meeting', 'text', 'social'] $$;
-- What counts as being in touch. A note does not.
create function crm.met() returns text[] language sql immutable set search_path = '' as $$ select array['call', 'email', 'meeting', 'text', 'social'] $$;

-- The network's name is kept for a social media message, and who wrote it for any message: 'in' is from them, 'out' is from the owner.
create function crm.check_log(op jsonb, kind text) returns void language plpgsql immutable set search_path = '' as $$
declare net text := btrim(op ->> 'network');
begin
  if kind <> all (crm.said()) then raise exception 'bad_value: kind must be note, call, email, meeting, text or social'; end if;
  if kind = 'social' and coalesce(net, '') = '' then raise exception 'bad_value: say in "network" where the message was, such as WhatsApp'; end if;
  if net is not null and kind <> 'social' then raise exception 'bad_value: only a social message has a network'; end if;
  if length(net) > 40 then raise exception 'bad_value: the name of the network is too long'; end if;
  if op ->> 'direction' not in ('in', 'out') then raise exception 'bad_value: direction is "in" (from them) or "out" (to them)'; end if;
end $$;

-- Swap the written-out lists for the functions above. It stops if any of them is not where it should be.
do $do$
declare x record; def text;
begin
  for x in select * from (values
    ('crm.run_op_1(jsonb,jsonb)', $a$if t not in ('note', 'call', 'email', 'meeting') then raise exception 'bad_value: kind must be note, call, email or meeting'; end if;$a$, $b$perform crm.check_log(op, t);$b$),
    ('crm.run_op_1(jsonb,jsonb)', $a$'direction', op -> 'direction')$a$, $b$'direction', op -> 'direction', 'network', btrim(op ->> 'network'))$b$),
    ('crm.run_op_1(jsonb,jsonb)', $a$activities.kind in ('note', 'call', 'email', 'meeting')$a$, $b$activities.kind = any (crm.said())$b$),
    ('crm.run_op_1(jsonb,jsonb)', $a$no such note, call, email or meeting$a$, $b$no such note, call, message or meeting$b$),
    ('crm.preview_of(uuid)', $a$not in ('note', 'call', 'email', 'meeting')$a$, $b$<> all (crm.said())$b$),
    ('crm.undo(uuid,text)', $a$in ('note', 'call', 'email', 'meeting')$a$, $b$= any (crm.said())$b$),
    ('crm.field_sql(text,text,text)', $a$in (''note'', ''call'', ''email'', ''meeting'')$a$, $b$= any (crm.said())$b$),
    ('crm.r_report_2(jsonb)', $a$kind in ('note', 'call', 'email', 'meeting', 'task_completed')$a$, $b$kind = any (crm.said() || 'task_completed'::text)$b$),
    ('crm.guard(uuid,uuid,jsonb)', $a$in ('note', 'call', 'email', 'meeting')$a$, $b$= any (crm.said())$b$),
    ('crm.told(uuid)', $a$in ('note', 'call', 'email', 'meeting')$a$, $b$= any (crm.said())$b$),
    ('crm.r_news(jsonb)', $a$in ('note', 'call', 'email', 'meeting')$a$, $b$= any (crm.said())$b$),
    ('crm.last_touch(uuid)', $a$a.kind in ('call', 'email', 'meeting')$a$, $b$a.kind = any (crm.met())$b$)) v(fn, old, new)
  loop
    def := pg_get_functiondef(x.fn::regprocedure);
    if position(x.old in def) = 0 then raise exception '% does not hold: %', x.fn, x.old; end if;
    execute replace(def, x.old, x.new);
  end loop;
end $do$;

revoke all on all functions in schema crm from public;
