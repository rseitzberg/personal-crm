-- Which of the owner's numbers a call is made from. The numbers are a setting; a call keeps the one it used as
-- written then, so swapping a number later does not rewrite history. As before, what earlier files made is patched.

alter table crm.tasks add column called_from text;
insert into crm.fields (object, key, label, type, position, options, standard, read_only) values
  ('task','called_from','Called from','text',31,'[]',true,false);
insert into crm.settings (key, value) values ('call_numbers', '[]');

do $do$
declare x record; def text;
begin
  for x in select * from (values
    ('crm.r_schema(jsonb)', $a$'check_days', crm.check_days()$a$, $b$'check_days', crm.check_days(), 'call_numbers', coalesce(crm.setting('call_numbers'), '[]')$b$),
    ('crm_api.manage(text,jsonb)', $a$else raise exception 'unknown_setting: %', k;$a$, $b$when 'call_numbers' then
        if jsonb_typeof(j) is distinct from 'array' then raise exception 'bad_value: give a list of numbers'; end if;
        if jsonb_array_length(j) > 10 or exists (select 1 from jsonb_array_elements(j) e where jsonb_typeof(e) <> 'object'
            or coalesce(btrim(e ->> 'name'), '') = '' or length(e ->> 'name') > 40 or coalesce(e ->> 'number', '') !~ '^[+0-9 ().-]{3,30}$') then
          raise exception 'bad_value: give up to 10 numbers, each with a short name and a phone number'; end if;
      else raise exception 'unknown_setting: %', k;$b$)) v(fn, old, new)
  loop
    def := pg_get_functiondef(x.fn::regprocedure);
    if position(x.old in def) = 0 then raise exception '% does not hold: %', x.fn, x.old; end if;
    execute replace(def, x.old, x.new);
  end loop;
end $do$;
