-- The CRM lives in two schemas, so it can share a Supabase project with other apps:
--   crm      private: tables and logic. Never exposed through the API.
--   crm_api  exposed: a handful of functions, each of which checks who is calling.
-- Nothing here touches public.*, and there are no triggers on auth.users.
-- supabase/roles.sql makes the two schemas and crm_migrator, the role this runs as.
grant usage on schema crm_api to anon, authenticated;

-- ---------------------------------------------------------------- people and bots
create table crm.owners (
  user_id uuid primary key,
  name text not null default 'Me',
  created_at timestamptz not null default now()
);
comment on table crm.owners is 'Who may use the app. Added on purpose by a script; signing in never makes someone an owner.';

create table crm.bots (
  id uuid primary key default gen_random_uuid(),
  name text not null unique check (name ~ '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$'),
  token_hash text not null unique,
  can_write boolean not null default true,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  -- stopped by the guard until the owner says otherwise; the guard counts from guard_from
  paused_at timestamptz,
  paused_why text,
  guard_from timestamptz not null default now()
);

create table crm.bot_log (
  id bigint generated always as identity primary key,
  bot_id uuid not null references crm.bots(id),
  at timestamptz not null default now(),
  action text not null,
  detail jsonb,
  error text
);
create index on crm.bot_log (bot_id, at);

create table crm.settings (key text primary key, value jsonb not null);
insert into crm.settings values
  ('timezone', '"America/Chicago"'),
  ('currency', '"USD"'),
  ('require_second_step', 'true'),
  -- Classes of bot changes that save right away. Deleting, merging and big batches always wait.
  ('approval', '{"details":"auto","notes":"auto","tasks":"auto","links":"auto","structure":"auto"}'),
  ('bulk_limit', '10'),
  -- What the owner calls things: {"deal": {"one": "Project", "many": "Projects"}}. Screens only; the API keeps its own words.
  ('names', '{}');

-- ---------------------------------------------------------------- pipelines
create table crm.pipelines (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  position int not null default 0,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create table crm.stages (
  id uuid primary key default gen_random_uuid(),
  pipeline_id uuid not null references crm.pipelines(id),
  name text not null check (btrim(name) <> ''),
  kind text not null default 'open' check (kind in ('open', 'won', 'lost')),
  position int not null default 0,
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create index on crm.stages (pipeline_id, position);

-- ---------------------------------------------------------------- records
create table crm.contacts (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text,
  email text, phone text,
  more_emails text[] not null default '{}', more_phones text[] not null default '{}',
  job_title text, address text, birthday date,
  lifecycle_stage text, lead_status text, source text, recording_consent text, no_group_email boolean,
  owner_id uuid references crm.owners(user_id),
  custom jsonb not null default '{}',
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  merged_into uuid references crm.contacts(id),
  constraint contact_has_something check (coalesce(first_name, last_name, email, phone) is not null)
);
-- Not unique: many people have no email, and households share one. Email is a matching hint.
create index on crm.contacts (email);

create table crm.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  domain text, website text, phone text,
  industry text, address text, description text,
  owner_id uuid references crm.owners(user_id),
  custom jsonb not null default '{}',
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  merged_into uuid references crm.companies(id)
);
create unique index companies_domain on crm.companies (domain) where archived_at is null;

create table crm.deals (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  amount numeric(14,2), currency text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  pipeline_id uuid not null references crm.pipelines(id),
  stage_id uuid not null references crm.stages(id),
  status text not null default 'open' check (status in ('open', 'won', 'lost')),
  close_date date, deal_type text, lost_reason text,
  stage_since timestamptz not null default now(),
  closed_at timestamptz,
  owner_id uuid references crm.owners(user_id),
  custom jsonb not null default '{}',
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  merged_into uuid references crm.deals(id)
);
create index on crm.deals (pipeline_id, stage_id);

create table crm.tasks (
  id uuid primary key default gen_random_uuid(),
  title text not null check (btrim(title) <> ''),
  description text,
  task_type text not null default 'todo',
  due_at timestamptz,
  priority text not null default 'normal',
  status text not null default 'pending',
  snoozed_until timestamptz,
  completed_at timestamptz,
  assigned_to uuid references crm.owners(user_id),
  contact_id uuid references crm.contacts(id),
  company_id uuid references crm.companies(id),
  deal_id uuid references crm.deals(id),
  -- why a bot queued it, and what to say
  source_agent text, reasoning text, suggested_script text, source_ref text,
  -- how a call went
  outcome text, next_step text, next_date date,
  -- for a meeting: how long, and an address or a link
  minutes int check (minutes between 1 and 1440), place text,
  custom jsonb not null default '{}',
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  merged_into uuid
);
create index on crm.tasks (status, due_at);
create index on crm.tasks (contact_id);
create index on crm.tasks (company_id);
create index on crm.tasks (deal_id);

-- Exactly two of the three are set: contact-company, contact-deal or company-deal.
create table crm.links (
  id uuid primary key default gen_random_uuid(),
  contact_id uuid references crm.contacts(id),
  company_id uuid references crm.companies(id),
  deal_id uuid references crm.deals(id),
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  constraint two_ends check (num_nonnulls(contact_id, company_id, deal_id) = 2),
  constraint links_once unique nulls not distinct (contact_id, company_id, deal_id)
);
create index on crm.links (company_id);
create index on crm.links (deal_id);

-- ---------------------------------------------------------------- the changeable part of the schema
create table crm.fields (
  id uuid primary key default gen_random_uuid(),
  object text not null check (object in ('contact', 'company', 'deal', 'task')),
  key text not null check (key ~ '^[a-z][a-z0-9_]{0,49}$'),
  label text not null check (btrim(label) <> ''),
  type text not null check (type in ('text', 'longtext', 'number', 'currency', 'date', 'datetime', 'enum',
                                     'boolean', 'email', 'phone', 'url', 'list', 'user', 'pipeline', 'stage', 'record')),
  options jsonb not null default '[]',
  standard boolean not null default false,
  read_only boolean not null default false,
  position int not null default 100,
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (object, key)
);

insert into crm.fields (object, key, label, type, position, options, standard, read_only) values
  ('contact','first_name','First name','text',1,'[]',true,false),
  ('contact','last_name','Last name','text',2,'[]',true,false),
  ('contact','email','Email','email',3,'[]',true,false),
  ('contact','phone','Phone','phone',4,'[]',true,false),
  ('contact','job_title','Job title','text',5,'[]',true,false),
  ('contact','lifecycle_stage','Lifecycle stage','enum',6,'[{"value":"subscriber","label":"Subscriber"},{"value":"lead","label":"Lead"},{"value":"opportunity","label":"Opportunity"},{"value":"customer","label":"Customer"},{"value":"personal","label":"Personal"},{"value":"other","label":"Other"}]',true,false),
  ('contact','lead_status','Lead status','enum',7,'[{"value":"new","label":"New"},{"value":"attempted","label":"Attempted to contact"},{"value":"connected","label":"Connected"},{"value":"in_progress","label":"In progress"},{"value":"bad_timing","label":"Bad timing"},{"value":"unqualified","label":"Unqualified"}]',true,false),
  ('contact','more_emails','Other emails','list',8,'[]',true,false),
  ('contact','more_phones','Other phones','list',9,'[]',true,false),
  ('contact','address','Address','longtext',10,'[]',true,false),
  ('contact','birthday','Birthday','date',11,'[]',true,false),
  ('contact','source','Source','text',12,'[]',true,false),
  ('contact','recording_consent','Call recording consent','enum',13,'[{"value":"yes","label":"Agreed"},{"value":"no","label":"Refused"}]',true,false),
  ('contact','no_group_email','No group emails','boolean',14,'[]',true,false),
  ('contact','owner_id','Owner','user',15,'[]',true,false),
  ('company','name','Name','text',1,'[]',true,false),
  ('company','domain','Domain','text',2,'[]',true,false),
  ('company','website','Website','url',3,'[]',true,false),
  ('company','phone','Phone','phone',4,'[]',true,false),
  ('company','industry','Industry','text',5,'[]',true,false),
  ('company','address','Address','longtext',6,'[]',true,false),
  ('company','description','About','longtext',7,'[]',true,false),
  ('company','owner_id','Owner','user',8,'[]',true,false),
  ('deal','name','Name','text',1,'[]',true,false),
  ('deal','amount','Amount','currency',2,'[]',true,false),
  ('deal','pipeline_id','Pipeline','pipeline',3,'[]',true,false),
  ('deal','stage_id','Stage','stage',4,'[]',true,false),
  ('deal','status','Status','enum',5,'[{"value":"open","label":"Open"},{"value":"won","label":"Closed won"},{"value":"lost","label":"Closed lost"}]',true,true),
  ('deal','close_date','Close date','date',6,'[]',true,false),
  ('deal','deal_type','Deal type','enum',7,'[{"value":"new_business","label":"New business"},{"value":"existing_business","label":"Existing business"},{"value":"renewal","label":"Renewal"}]',true,false),
  ('deal','lost_reason','Reason lost','text',8,'[]',true,false),
  ('deal','currency','Currency','text',9,'[]',true,false),
  ('deal','owner_id','Owner','user',10,'[]',true,false),
  ('task','title','Title','text',1,'[]',true,false),
  ('task','task_type','Type','enum',2,'[{"value":"call","label":"Call"},{"value":"email","label":"Email"},{"value":"meeting","label":"Meeting"},{"value":"todo","label":"To-do"}]',true,false),
  ('task','due_at','Due','datetime',3,'[]',true,false),
  ('task','priority','Priority','enum',4,'[{"value":"high","label":"High"},{"value":"normal","label":"Normal"},{"value":"low","label":"Low"}]',true,false),
  ('task','status','Status','enum',5,'[{"value":"pending","label":"Pending"},{"value":"completed","label":"Completed"},{"value":"snoozed","label":"Snoozed"}]',true,false),
  ('task','snoozed_until','Snoozed until','datetime',6,'[]',true,false),
  ('task','description','Details','longtext',7,'[]',true,false),
  ('task','reasoning','Why this task','longtext',8,'[]',true,false),
  ('task','suggested_script','Talking points','longtext',9,'[]',true,false),
  ('task','outcome','Outcome','enum',10,'[{"value":"reached","label":"Reached"},{"value":"voicemail","label":"Voicemail"},{"value":"no_answer","label":"No answer"},{"value":"wrong_number","label":"Wrong number"}]',true,false),
  ('task','next_step','Next step','text',11,'[]',true,false),
  ('task','next_date','Next date','date',12,'[]',true,false),
  ('task','contact_id','Contact','record',13,'[]',true,false),
  ('task','company_id','Company','record',14,'[]',true,false),
  ('task','deal_id','Deal','record',15,'[]',true,false),
  ('task','assigned_to','Assigned to','user',16,'[]',true,false),
  ('task','source_agent','Queued by','text',17,'[]',true,true),
  ('task','source_ref','Source','text',18,'[]',true,false),
  ('task','minutes','Minutes','number',19,'[]',true,false),
  ('task','place','Place or link','text',20,'[]',true,false);

with p as (insert into crm.pipelines (name, position) values ('Sales', 1) returning id)
insert into crm.stages (pipeline_id, name, kind, position)
select p.id, s.name, s.kind, s.pos from p, (values
  ('New', 'open', 1), ('Contacted', 'open', 2), ('Meeting booked', 'open', 3),
  ('Proposal sent', 'open', 4), ('Won', 'won', 5), ('Lost', 'lost', 6)) s(name, kind, pos);

-- ---------------------------------------------------------------- changes: the log, the approval queue and undo
create table crm.changes (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity unique,
  actor_kind text not null check (actor_kind in ('owner', 'bot', 'system')),
  actor text not null,
  bot_id uuid references crm.bots(id),
  asked_by text,
  reason text,
  source_ref text unique,
  ops jsonb not null,
  status text not null check (status in ('pending', 'applied', 'rejected', 'withdrawn', 'failed', 'undone')),
  waits_for text[] not null default '{}',
  preview jsonb,
  result jsonb,
  note text,
  edited boolean not null default false,
  undoes uuid references crm.changes(id),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  guard text, -- why the guard held it
  seen_at timestamptz, -- the owner has looked at what a bot saved
  feedback text, feedback_at timestamptz, feedback_done_at timestamptz, feedback_reply text,
  answers uuid references crm.changes(id) -- the change whose feedback this one acts on
);
create index on crm.changes (bot_id, created_at);
create index on crm.changes (status, seq);

-- Before and after of every row a change touched. This is what undo reads.
create table crm.change_rows (
  id bigint generated always as identity primary key,
  change_id uuid not null references crm.changes(id) deferrable initially deferred,
  tbl text not null,
  row_id uuid not null,
  before jsonb,
  after jsonb
);
create index on crm.change_rows (change_id);
create index on crm.change_rows (row_id);

-- ---------------------------------------------------------------- timeline
create table crm.activities (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity unique,
  kind text not null check (kind in ('created', 'updated', 'stage_changed', 'archived', 'restored', 'merged',
    'linked', 'unlinked', 'note', 'call', 'email', 'meeting', 'broadcast', 'task_created', 'task_completed', 'imported')),
  at timestamptz not null default now(),
  title text, body text,
  data jsonb not null default '{}',
  actor_kind text not null, actor text not null,
  change_id uuid,
  recorded_at timestamptz not null default now(),
  retracted_at timestamptz
);
create table crm.activity_links (
  id uuid primary key default gen_random_uuid(),
  activity_id uuid not null references crm.activities(id),
  object text not null check (object in ('contact', 'company', 'deal', 'task')),
  object_id uuid not null,
  unique (activity_id, object, object_id)
);
create index on crm.activity_links (object, object_id);

create function crm.keep_history() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and to_jsonb(new) - 'retracted_at' = to_jsonb(old) - 'retracted_at' then return new; end if;
  raise exception 'history_is_permanent: timeline entries cannot be changed or removed';
end $$;
create trigger keep_history before update or delete on crm.activities for each row execute function crm.keep_history();

-- ---------------------------------------------------------------- segments and imports
-- An active segment is a filter, worked out each time it is read. A static one is a list of records.
create table crm.segments (
  id uuid primary key default gen_random_uuid(),
  object text not null check (object in ('contact', 'company', 'deal')),
  name text not null check (btrim(name) <> ''),
  kind text not null check (kind in ('active', 'static')),
  filter jsonb,
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint active_has_filter check (kind = 'static' or filter is not null)
);
create unique index segments_name on crm.segments (object, lower(name)) where archived_at is null;
create table crm.segment_members (
  id uuid primary key default gen_random_uuid(),
  segment_id uuid not null references crm.segments(id),
  record_id uuid not null,
  added_at timestamptz not null default now(),
  unique (segment_id, record_id)
);
create index on crm.segment_members (record_id);

-- One row per import that was saved. The change it belongs to holds the rows and can be undone.
create table crm.imports (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  change_id uuid not null references crm.changes(id) deferrable initially deferred,
  columns jsonb not null, map jsonb not null, summary jsonb not null,
  created_by text not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- workflows
-- When something happens to a record, a list of steps runs for it. See 20261226220400_workflows.sql.
create table crm.workflows (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  object text not null check (object in ('contact', 'company', 'deal', 'task')),
  trigger jsonb not null,
  steps jsonb not null,
  again boolean not null default false, -- may the same record go through it more than once?
  state text not null default 'draft' check (state in ('draft', 'active', 'paused')),
  why text, -- set when the CRM paused it by itself
  active_since timestamptz,
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create unique index workflows_name on crm.workflows (lower(name)) where archived_at is null;
-- Who matched the last time we looked, so that only a record that starts to match sets it off.
create table crm.workflow_inside (
  workflow_id uuid not null references crm.workflows(id),
  record_id uuid not null,
  primary key (workflow_id, record_id)
);
-- One record going through one workflow. It carries its own remaining steps, so editing the workflow does not disturb it.
create table crm.workflow_runs (
  id bigint generated always as identity primary key,
  workflow_id uuid not null references crm.workflows(id),
  record_id uuid not null,
  state text not null default 'running' check (state in ('running', 'done', 'failed', 'stopped')),
  rest jsonb not null,
  due_at timestamptz not null default now(),
  existing boolean not null default false, -- the owner chose to start it for records that already matched
  depth int not null default 0, -- how many workflows set each other off before this one
  started_at timestamptz not null default now(),
  ended_at timestamptz
);
create index on crm.workflow_runs (due_at) where state = 'running';
create index on crm.workflow_runs (workflow_id, record_id);
create unique index workflow_runs_one on crm.workflow_runs (workflow_id, record_id) where state = 'running';
create table crm.workflow_log (
  id bigint generated always as identity primary key,
  run_id bigint not null references crm.workflow_runs(id),
  at timestamptz not null default now(),
  step text not null, result text not null,
  change_id uuid
);
create index on crm.workflow_log (run_id);
-- What a workflow asks a bot to take over.
create table crm.handoffs (
  id uuid primary key default gen_random_uuid(),
  run_id bigint not null references crm.workflow_runs(id),
  bot_id uuid references crm.bots(id), -- empty: whichever bot asks first
  object text not null, record_id uuid not null,
  message text not null,
  created_at timestamptz not null default now(),
  done_at timestamptz, done_by text, reply text
);

-- ---------------------------------------------------------------- emails
-- See 20261226220500_emails.sql. Texts may say {{first_name}}.
create table crm.templates (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  subject text not null, body text not null,
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create unique index templates_name on crm.templates (lower(name)) where archived_at is null;
create table crm.emails (
  id uuid primary key default gen_random_uuid(),
  subject text not null, preview_text text, body text not null,
  sender_name text, reply_to text,
  people uuid[] not null default '{}', segments uuid[] not null default '{}',
  state text not null default 'draft' check (state in ('draft', 'ready')), -- ready: approved by the owner
  approved_at timestamptz,
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
-- Written when the owner approves: who gets it, and exactly what each of them gets.
create table crm.email_people (
  id uuid primary key default gen_random_uuid(),
  email_id uuid not null references crm.emails(id),
  contact_id uuid not null references crm.contacts(id),
  address text not null, subject text not null, body text not null,
  state text not null default 'waiting' check (state in ('waiting', 'sent', 'skipped')),
  at timestamptz,
  unique (email_id, contact_id)
);

-- ---------------------------------------------------------------- booking pages
-- Where people outside pick a free time. See 20261226220600_meetings.sql.
create table crm.booking_pages (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> '' and length(name) <= 100),
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,48}$'),
  minutes int not null check (minutes between 5 and 480),
  hours jsonb not null, -- [{"day": 1, "from": "09:00", "to": "17:00"}], 1 is Monday, in the owner's time zone
  notice_hours int not null check (notice_hours between 0 and 720),
  days_ahead int not null check (days_ahead between 1 and 365),
  gap int not null check (gap between 0 and 240), -- minutes kept free around each meeting
  place text, intro text,
  state text not null default 'closed' check (state in ('open', 'closed')),
  created_by text not null default 'system',
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create unique index booking_pages_slug on crm.booking_pages (slug) where archived_at is null;

-- ---------------------------------------------------------------- the owner's own screen setup
create table crm.views (
  id uuid primary key default gen_random_uuid(),
  object text not null check (object in ('contact', 'company', 'deal', 'task')),
  name text not null check (btrim(name) <> ''),
  definition jsonb not null default '{}',
  pinned boolean not null default false,
  created_by text not null default 'owner',
  created_at timestamptz not null default now(),
  unique (object, name)
);

-- Second lock: even if a table were ever exposed by mistake, only our own role gets past this.
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = 'crm' loop
    execute format('alter table crm.%I enable row level security', t.tablename);
    continue when t.tablename = 'migration_ledger';
    execute format('alter table crm.%I force row level security', t.tablename);
    execute format('create policy ours on crm.%I to %I using (true) with check (true)', t.tablename, current_user);
    execute format('revoke all on crm.%I from public, anon, authenticated', t.tablename);
  end loop;
end $$;
