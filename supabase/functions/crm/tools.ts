import { toTable } from './csv.ts';

// What a bot can ask for. Every tool ends in crm_api.bot, which decides what is allowed.
type Json = Record<string, any>;
export type Tool = { name: string; description: string; inputSchema: Json; run: (a: Json) => [action: string, args: Json]; shape?: (r: any, a: Json) => any };

const str = (description: string) => ({ type: 'string', description });
const object = (list = ['contact', 'company', 'deal', 'task']) => ({ type: 'string', enum: list });
const schema = (properties: Json, required: string[] = []) => ({ type: 'object', properties, required });
const FILTER = 'Filter: {"and":[...]}, {"or":[...]}, {"not":f}, {"field":key,"op":op,"value":v} or {"linked":"company","id":id} / {"linked":"company","where":f} or {"segment":id or name}. ' +
  'op: eq, neq, contains, not_contains, starts, gt, gte, lt, lte, in, empty, not_empty; for dates also today, past, future, within_last_days, within_next_days, older_than_days. ' +
  'Besides the fields in crm_schema you can use created_at, updated_at, created_by and last_activity_at.';
const id = 'crm id (uuid)';

export const OPS = `Operations, run in order, all or nothing:
- {"op":"create"|"upsert","object":"contact"|"company"|"deal"|"task","values":{field:value},"ref":"name"}. upsert finds a contact by email, then phone, and a company by domain, then phone, then name, and updates it; otherwise it creates. "keep_existing":true only fills empty fields. Prefer upsert for people and companies.
- {"op":"update","object":...,"id":...,"values":{...}}
- {"op":"link"|"unlink","a":{"object":"contact","id":...},"b":{"object":"company","id":...},"primary":true}
- {"op":"relate","contact":id,"other":id,"what":"Sister","back":"Brother"} says who the other person is to the contact, and the other way round (left out, common ones are filled in); one per pair, sent again it replaces the old one. {"op":"unrelate","contact":id,"other":id}
- {"op":"set_date","contact":id,"what":"Wedding anniversary","on":"2012-06-14","yearly":true} keeps a date that matters, other than the birthday (that is the field birthday); one per name, sent again it replaces the old one. "yearly":false for something that happens once. {"op":"remove_date","contact":id,"what":...}
- {"op":"confirm","object":"contact"|"company","id":...} says their details are still right, which takes them off the list in crm_check. Only confirm what you have checked, and say where in the reason. "at" says when, if it was not just now.
- {"op":"log","kind":"note"|"call"|"email"|"meeting"|"text"|"social","text":...,"on":[{"object":...,"id":...}],"at":ISO time,"outcome":...,"source_url":...,"direction":"in"|"out"}  "text" is a text message. "social" is a message on a social network and also needs "network", such as "WhatsApp" or "Instagram". direction: "in" is from them, "out" is from the owner.
- {"op":"complete_task","id":...,"outcome":"reached"|"voicemail"|"no_answer"|"wrong_number","text":...,"next_step":...,"next_date":...}
- {"op":"follow"|"unfollow","object":"contact"|"company"|"deal","id":...}: you then get a report of every task finished and every call, email, meeting or message written down there (crm_reports). For a company that includes the people linked to it. A bot follows for itself; the owner can say "bot":name.
- A task can carry what a call should cover: "watch_words" (words or phrases to look for in the transcript), "watch_notes" (what to note from the call), "cues" (lines "words: what to show the owner"), "questions" (one per line), "report_to" (names of other bots to tell the result). Recording consent is the owner's to record.
- {"op":"create_field","object":...,"label":...,"type":"text"|"longtext"|"number"|"currency"|"date"|"enum"|"boolean"|"email"|"phone"|"url","options":["A","B"]}; {"op":"update_field","object":...,"key":...,"label":...,"options":[...]}
- {"op":"create_pipeline","name":...,"stages":["New","Talking","Won","Lost"]}; for things that are not sales add "sales":false (it gets Done and Dropped instead of Won and Lost, and stays out of the money and sales reports) and "item":"Project", what one of them is called; what is in it is still a deal here; {"op":"update_pipeline","id":...,"name":...,"stage_order":[ids]}; {"op":"create_stage","pipeline_id":...,"name":...}; {"op":"update_stage","id":...,"name":...}
- {"op":"create_segment","name":...,"object":"contact"|"company"|"deal","filter":f} keeps itself up to date (filter as in crm_list); with "kind":"static" it keeps today's matches, or the ids in "records". {"op":"update_segment","id":...,"name":...,"filter":f}; {"op":"segment_add"|"segment_remove","id":...,"records":[ids]} for static ones
- {"op":"create_workflow","name":...,"object":"contact"|"company"|"deal"|"task","trigger":t,"steps":[s],"again":false} makes a draft; {"op":"update_workflow","id":...,...}; {"op":"start_workflow","id":...} always waits for the owner; {"op":"pause_workflow"|"archive_workflow","id":...}.
  trigger: {"on":"added","filter":f}, {"on":"changed","field":key,"filter":f} (a deal reaching a stage: field stage_id and a filter on stage_id) or {"on":"matches","filter":f}. "again":true lets a record go through more than once.
  steps: {"do":"task","title":...,"task_type":...,"due_in_days":2,"reasoning":...,"suggested_script":...}, {"do":"note","text":...}, {"do":"update","values":{...}}, {"do":"add_to_segment"|"remove_from_segment","segment":id}, {"do":"wait","days":3}, {"do":"if","filter":f,"then":[s],"else":[s]}, {"do":"hand_off","to":bot name,"message":...}. "on":"company" makes update and segment steps act on the linked company. Texts can say {{first_name}}, {{company.name}} or {{first_name|there}}.
- {"op":"create_template","name":...,"subject":...,"body":...}; {"op":"update_template","id":...,...}
- {"op":"create_email","subject":...,"body":...,"to":[contact ids],"segments":[ids],"template":name,"preview_text":...,"sender_name":...,"reply_to":...} makes a draft in plain text; {"op":"update_email","id":...,...}; {"op":"approve_email","id":...} always waits for the owner. Subject and body can say {{first_name}}, {{company.name}} or {{first_name|there}}. The CRM sends nothing itself: once approved, whoever sends one person's email records it with {"op":"mark_sent","id":email,"contact":id}. Do not send any yourself unless the owner told you to.
- A meeting is a task with "task_type":"meeting", "due_at" (its start), "minutes" and "place" (an address or a link). Check crm_free_times first if there is a booking page.
- {"op":"create_booking_page","name":...,"slug":"intro-call","minutes":30,"hours":[{"day":1,"from":"09:00","to":"17:00"}],"notice_hours":4,"days_ahead":30,"gap":0,"place":...,"intro":...} (day 1 is Monday); {"op":"update_booking_page","id":...,...}; {"op":"open_booking_page","id":...} always waits for the owner; {"op":"close_booking_page","id":...}
- {"op":"merge","object":...,"keep":id,"lose":id}; {"op":"archive"|"restore","object":...,"id":...}; {"op":"retract","id":activity id}; {"op":"archive_field"|"archive_stage"|"archive_pipeline"|"archive_segment"|"archive_template"|"archive_email"|"archive_booking_page",...}
Use "$name" as an id to point at an earlier step's "ref". Tasks take contact_id, company_id and deal_id, plus reasoning (why) and suggested_script (talking points). Deals take stage_id as an id or a stage name.`;

const split = (name = '') => { const p = name.trim().split(/\s+/); return p.length > 1 ? { first_name: p.slice(0, -1).join(' '), last_name: p.at(-1) } : { first_name: p[0] || undefined }; };
const drop = (o: Json) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== ''));

const lines = (v: any) => (Array.isArray(v) ? v.join('\n') : v);
function planCall(a: Json): [string, Json] {
  if (!a.company?.name && !a.person) throw new Error('bad_value: give a company or a person');
  const ops: Json[] = [];
  // anything else said about them goes into the field of that name; keep_existing leaves what is there alone
  if (a.company?.name) ops.push({ op: 'upsert', object: 'company', ref: 'company', keep_existing: true, values: drop(a.company) });
  if (a.person) { const { name, role, ...more } = a.person; ops.push({ op: 'upsert', object: 'contact', ref: 'person', keep_existing: true, values: drop({ ...split(name), ...(role && { job_title: role }), ...more }) }); }
  if (a.company?.name && a.person) ops.push({ op: 'link', a: { object: 'contact', id: '$person' }, b: { object: 'company', id: '$company' } });
  ops.push({ op: 'create', object: 'task', ref: 'call', values: drop({
    title: `Call ${a.person?.name ?? a.company.name}`, task_type: 'call', due_at: a.due, reasoning: a.reason, suggested_script: a.script, source_ref: a.source_ref,
    contact_id: a.person && '$person', company_id: a.company?.name && '$company', priority: a.priority,
    watch_words: a.watch_words, watch_notes: a.watch_notes, cues: lines(a.cues), questions: lines(a.questions), report_to: a.report_to }) });
  return ['submit', drop({ ops, source_ref: a.source_ref, asked_by: a.asked_by, reason: a.reason })];
}
export function importArgs(a: Json): [string, Json] {
  const { reason, asked_by, source_ref, dry_run, csv, columns, rows, ...rest } = a;
  return ['submit', drop({ reason: reason ?? 'Import', asked_by, source_ref, dry_run, ops: [drop({ ...rest, op: 'import', ...toTable({ csv, columns, rows }) })] })];
}
// Names the ids a planned call ended up with.
function callIds(r: any) {
  if (!r?.results) return r;
  const { results, ...rest } = r, by = (o: string) => results.find((x: Json) => x.object === o);
  const c = by('company'), p = by('contact');
  return { ...rest, company_id: c?.id, person_id: p?.id, call_id: by('task')?.id, created: { company: c?.created, person: p?.created }, possible_duplicates: [...(c?.possible_duplicates ?? []), ...(p?.possible_duplicates ?? [])] };
}

export const TOOLS: Tool[] = [
  { name: 'crm_schema', description: 'Fields of every object (built-in and custom), dropdown options, pipelines and stages, time zone, and what saves at once or waits. Read this before writing.', inputSchema: schema({}), run: () => ['schema', {}] },
  { name: 'crm_submit', description: `Change the CRM. Everyday changes save at once and can be undone by the owner. Deleting, merging and big batches wait for the owner; the answer then has status "pending". Sending the same or nearly the same thing over and over stops you until the owner lets you go on, so never retry blindly after an error. ${OPS}`,
    inputSchema: schema({ ops: { type: 'array', items: { type: 'object' } }, reason: str('Why, in one or two plain sentences. The owner reads this.'), asked_by: str('Who you are working for'),
      source_ref: str('Your own reference. Sending the same one again returns the first result instead of doing it twice.'), answers: str('The review_id of your earlier change, when this one acts on what the owner sent back') }, ['ops', 'reason']), run: (a) => ['submit', a] },
  { name: 'crm_review_status', description: 'What happened to a change you sent: pending, approved, rejected, withdrawn, failed or undone.', inputSchema: schema({ review_id: str(id), source_ref: str('or your source_ref') }), run: (a) => ['status', a], shape: callIds },
  { name: 'crm_feedback', description: 'What the owner sent back about your earlier changes. Ask when an answer says suggestions_waiting. Then either send the correction with crm_submit and "answers": review_id, or call this again with review_id and a short reply.',
    inputSchema: schema({ review_id: str('The change you are answering'), reply: str('Your answer, if nothing needs changing') }), run: (a) => ['feedback', a] },
  { name: 'crm_withdraw', description: 'Take back your own change while it still waits.', inputSchema: schema({ review_id: str(id) }, ['review_id']), run: (a) => ['withdraw', a] },
  { name: 'crm_search', description: 'Find records of any kind by words, email or phone.', inputSchema: schema({ q: str('What to look for') }, ['q']), run: (a) => ['search', a] },
  { name: 'crm_list', description: `List records. ${FILTER}`, inputSchema: schema({ object: object(), filter: { type: 'object' }, q: str('Words to look for'), sort: { type: 'array', items: { type: 'object' }, description: '[{"field":key,"dir":"asc"|"desc"}]' },
      limit: { type: 'integer' }, offset: { type: 'integer' } }, ['object']), run: (a) => ['list', a] },
  { name: 'crm_get', description: 'One record with its links and open tasks, and for a contact how they are related to others and the dates that matter. An id that was merged away leads to the record it became.', inputSchema: schema({ object: object(), id: str(id) }, ['object', 'id']), run: (a) => ['record', a] },
  { name: 'crm_timeline', description: 'What happened, newest first: for one record, or everywhere if you give none. kinds: note, call, email, meeting, text, social, created, updated, stage_changed, task_created, task_completed, linked, unlinked, merged, archived, restored.',
    inputSchema: schema({ object: object(), id: str(id), kinds: { type: 'array', items: { type: 'string' } }, before: str('ISO time of the oldest one you have, for what came before it'), before_seq: { type: 'integer', description: 'its seq' }, limit: { type: 'integer' } }), run: (a) => ['timeline', a] },
  { name: 'crm_events', description: 'Everything after a cursor, oldest first. Keep "next" and send it as "after" next time.', inputSchema: schema({ after: { type: 'integer' }, limit: { type: 'integer' } }), run: (a) => ['events', a] },
  { name: 'crm_dashboard', description: 'The daily briefing: tasks due and overdue, birthdays and other dates in the next two weeks, people to be in touch with (contact field keep_in_touch_days), how many records have details to check (crm_check), pipeline value, deals needing attention, recent activity, core reports.', inputSchema: schema({}), run: () => ['dashboard', {}] },
  { name: 'crm_report', description: 'One report. metric: pipeline_value, conversion, velocity, task_completion or activity.', inputSchema: schema({ metric: { type: 'string', enum: ['pipeline_value', 'conversion', 'velocity', 'task_completion', 'activity'] }, days: { type: 'integer' }, pipeline_id: str(id) }, ['metric']), run: (a) => ['report', a] },
  { name: 'crm_board', description: 'A pipeline with its stages, counts, totals and deals.', inputSchema: schema({ pipeline_id: str(id), filter: { type: 'object' }, q: str('Words to look for') }), run: (a) => ['board', a] },
  { name: 'crm_check', description: 'People and companies whose details may be out of date: not confirmed for a while (why "old") or with no way to reach them ("unreachable"). Look them up, then fix what changed with crm_submit, or confirm what is still right.', inputSchema: schema({ object: object(['contact', 'company']), limit: { type: 'integer' }, offset: { type: 'integer' } }), run: (a) => ['check', a] },
  { name: 'crm_duplicates', description: 'Pairs that look like the same person or company. Look at both before you propose a merge.', inputSchema: schema({}), run: () => ['duplicates', {}] },
  { name: 'crm_import', description: 'Import many contacts, companies, or both from one table. Finds who is already here (contacts by email, then phone; companies by domain, then phone, then name), updates them, adds the rest, and links each person to their company. Use dry_run first to see the totals. At most 2000 rows at a time. A large import waits for the owner.',
    inputSchema: schema({ name: str('What to call this import'), csv: str('CSV text with a heading row'), rows: { type: 'array', items: {}, description: 'or rows: objects {heading: value}, or lists of values together with columns' }, columns: { type: 'array', items: { type: 'string' } },
      map: { type: 'object', description: '{heading: "contact.<field>" or "company.<field>" or null}. Also contact.full_name and contact.note. Left out, headings are matched for you.' },
      keep: { description: 'Fields whose existing value must not be overwritten, such as ["contact.phone"], or true for all' }, update_existing: { type: 'boolean', description: 'false leaves records that are already here alone' },
      segment: str('Also save the people (or companies) as a static segment with this name'), dry_run: { type: 'boolean' }, reason: str('Why. The owner reads this.'), asked_by: str('Who you are'), source_ref: str('Your own reference, so that a repeat is not imported twice') }, ['reason']), run: importArgs },
  { name: 'crm_segments', description: 'Saved groups of records with how many are in each. List the members with crm_list and the filter {"segment": id}. Make or change them with crm_submit.', inputSchema: schema({ object: object(['contact', 'company', 'deal']) }), run: (a) => ['segments', a] },
  { name: 'crm_segment_preview', description: 'How many records a filter matches, with ten examples, before you save it as a segment.', inputSchema: schema({ object: object(['contact', 'company', 'deal']), filter: { type: 'object' } }, ['object', 'filter']), run: (a) => ['segment_preview', a] },
  { name: 'crm_workflows', description: 'Workflows with their state and how many records are going through them. With an id: also the last 50 records and what happened to each. Make or change them with crm_submit.', inputSchema: schema({ id: str(id) }), run: (a) => ['workflows', a] },
  { name: 'crm_workflow_estimate', description: 'How many records match a trigger\'s filter now, with ten examples, before the workflow is started.', inputSchema: schema({ object: object(), trigger: { type: 'object' } }, ['object', 'trigger']), run: (a) => ['workflow_estimate', a] },
  { name: 'crm_templates', description: 'Email templates. Make or change them with crm_submit.', inputSchema: schema({ id: str(id) }), run: (a) => ['templates', a] },
  { name: 'crm_emails', description: 'Email drafts and approved emails, with how many people are waiting, sent and skipped. With an id: also the people and the exact text for each. Make or change them with crm_submit.', inputSchema: schema({ id: str(id) }), run: (a) => ['emails', a] },
  { name: 'crm_email_preview', description: 'Who would get an email, what each would read, and who is left out and why. Give the id of a draft, or subject, body, to and segments.', inputSchema: schema({ id: str(id), subject: str('Subject'), body: str('Text'), to: { type: 'array', items: { type: 'string' } }, segments: { type: 'array', items: { type: 'string' } }, limit: { type: 'integer' }, offset: { type: 'integer' } }), run: (a) => ['email_preview', a] },
  { name: 'crm_booking_pages', description: 'Pages where people outside pick a free time for a meeting, and whether each is open.', inputSchema: schema({ id: str(id) }), run: (a) => ['booking_pages', a] },
  { name: 'crm_free_times', description: 'Free starting times on a booking page, open or not: inside its hours and clear of planned meetings.', inputSchema: schema({ id: str('The page\'s id or slug'), from: str('Date, such as 2026-12-28. Today if left out'), days: { type: 'integer', description: 'Up to 31, 14 if left out' } }, ['id']), run: (a) => ['free_times', a] },
  { name: 'crm_handoffs', description: 'What the owner\'s workflows ask you to take over. Ask when an answer says handoffs_waiting. When one is done, call this again with its id and a short reply.', inputSchema: schema({ id: str('The one you finished'), reply: str('What you did') }), run: (a) => ['handoffs', a] },
  // The names Quorumplane's contract uses.
  { name: 'crm_plan_call', description: 'Give the owner a call to make, with the company and/or person it is with. Finds or adds them, links them, and makes the task. With "due" it is set for that time; without, it goes in the queue. Fill in every field you know (crm_schema lists them); what is already there is kept. You get the result through crm_reports.',
    inputSchema: schema({ source_ref: str('qp:task:<id>, or qp:task:<id>#2 for a second call from one task'), company: { type: 'object', description: '{name, website, phone, and any other company field}' }, person: { type: 'object', description: '{name, role, phone, email, and any other contact field}' },
      reason: str('Why call'), script: str('Talking points'), asked_by: str('Who you are'), due: str('ISO time with offset. Leave out to put the call in the queue'), priority: { type: 'string', enum: ['high', 'normal', 'low'] },
      watch_words: { type: 'array', items: { type: 'string' }, description: 'Words or phrases to look for in what was said' }, watch_notes: str('What to note from the call'),
      cues: { type: 'array', items: { type: 'string' }, description: 'Cue cards, each "words: what to show the owner"' }, questions: { type: 'array', items: { type: 'string' }, description: 'Questions to ask' },
      report_to: { type: 'array', items: { type: 'string' }, description: 'Names of other bots to tell the result' } }, ['source_ref', 'reason']), run: planCall, shape: callIds },
  { name: 'crm_reports', description: 'How things went that you asked for or follow: finished tasks with outcome, next step, what the call covered and the lines matching your words, and calls, emails, meetings and messages written down on records you follow. Ask when an answer says reports_waiting. Then act on each, and call this again with its ids.',
    inputSchema: schema({ ids: { type: 'array', items: { type: 'string' }, description: 'report_ids you have dealt with' } }), run: (a) => ['reports', a] },
  { name: 'crm_add_note', description: 'Add a note to a person.', inputSchema: schema({ person_id: str(id), text: str('The note'), source_url: str('Where it came from'), asked_by: str('Who you are') }, ['person_id', 'text']),
    run: (a) => ['submit', drop({ asked_by: a.asked_by, reason: 'Note', ops: [drop({ op: 'log', text: a.text, source_url: a.source_url, on: [{ object: 'contact', id: a.person_id }] })] })] },
  { name: 'crm_find_person', description: 'Find people by name, email or phone.', inputSchema: schema({ q: str('Name, email or phone') }, ['q']), run: (a) => ['list', { object: 'contact', q: a.q, limit: 10 }] },
  { name: 'crm_get_person', description: 'One person with their links and open tasks.', inputSchema: schema({ person_id: str(id) }, ['person_id']), run: (a) => ['record', { object: 'contact', id: a.person_id }] },
  { name: 'crm_last_interactions', description: 'How the last calls with a person or company went.', inputSchema: schema({ person_id: str(id), company_id: str(id), limit: { type: 'integer' } }),
    run: (a) => ['list', { object: 'task', limit: a.limit ?? 5, sort: [{ field: 'completed_at', dir: 'desc' }], filter: { and: [{ field: 'task_type', value: 'call' }, { field: 'status', value: 'completed' },
      ...(a.person_id ? [{ field: 'contact_id', value: a.person_id }] : []), ...(a.company_id ? [{ field: 'company_id', value: a.company_id }] : [])] } }],
    shape: (r) => r.rows.map((t: Json) => ({ call_id: t.id, time: t.completed_at, outcome: t.outcome, next_step: t.next_step, next_date: t.next_date })) },
];
