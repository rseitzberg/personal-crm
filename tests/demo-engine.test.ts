// The demo's stand-in must give the same answers as the database, or the demo misleads.
import { expect, test, vi } from 'vitest';
import { createEngine } from '../web/src/demo/engine';
import { OWNER, freshCrm } from './db';

process.env.TZ = 'America/Chicago'; // the demo uses the browser's time zone, the database its setting
type Call = (fn: string, args: object) => Promise<any>;
const pick = (s: any) => ({ ...s, import_id: undefined, segment_id: undefined, name: undefined });

async function story(call: Call) {
  const seen: any[] = [], write = (ops: object[], meta: object = {}) => call('write', { ops, meta }), read = (action: string, args: object = {}) => call('read', { action, args });
  const columns = ['Name', 'E-mail 1 - Value', 'Phone', 'Company', 'Website', 'Birthday', 'Notes', 'Labels'], map = await read('import_map', { columns });
  seen.push(map, await read('import_map', { columns: ['Name', 'Domain', 'Phone', 'Industry'] }));
  await write([{ op: 'create', object: 'contact', values: { first_name: 'Ada', last_name: 'Lane', email: 'ada@x.example', phone: '312 555 0101' } }]);
  const op = { op: 'import', name: 'File', columns, map, segment: 'From the file', keep: ['contact.phone'], rows: [
    ['Ada Lane', 'ADA@x.example', '312 555 0102', 'Lane Ltd', 'https://www.lane.example/a', '1990-02-01', 'Met in May', 'x'], ['Bo Finn', 'bo@x.example ::: bo2@x.example', '', 'Lane Ltd', '', 'soon', '', ''],
    ['', '', '', '', '', '1990-02-01', '', ''], ['', '', '', '', '', '', '', ''], ['Cy Moss', 'not an email', '', '', '', '', '', '']] };
  seen.push(pick((await write([op], { dry_run: true })).results[0]), (await read('list', { object: 'contact' })).total);
  const done = await write([op]); seen.push(pick(done.results[0]));
  seen.push(pick((await write([{ ...op, segment: null }])).results[0]));
  const people = async () => (await read('list', { object: 'contact' })).rows.map((c: any) => [c.first_name, c.last_name, c.email, c.more_emails, c.phone, c.more_phones, c.birthday, c.links_.company?.title ?? null]);
  seen.push(await people(), (await read('timeline', {})).items.map((i: any) => i.kind));
  const all = (await read('list', { object: 'contact' })).rows, ada = all[0].id, bo = all[1].id;
  const [act, top] = (await write([{ op: 'create_segment', name: 'With birthday', filter: { field: 'birthday', op: 'not_empty' } }, { op: 'create_segment', name: 'Top', kind: 'static', records: [bo] }])).results.map((r: any) => r.id);
  seen.push((await read('segments')).map((s: any) => [s.name, s.kind, s.member_count]), (await read('record', { object: 'contact', id: ada })).segments.map((s: any) => s.name));
  await write([{ op: 'segment_add', id: top, records: [ada, bo] }]); const cut = await write([{ op: 'segment_remove', id: top, records: [bo] }]);
  seen.push((await read('list', { object: 'contact', filter: { segment: top } })).total); await call('undo', { id: cut.review_id }); seen.push((await read('list', { object: 'contact', filter: { segment: top } })).total);
  for (const bad of [{ op: 'segment_add', id: act, records: [ada] }, { op: 'create_segment', name: 'TOP', kind: 'static' }, { op: 'create_segment', name: 'x', filter: { field: 'nope', value: 1 } }, { op: 'update_segment', id: act, filter: { segment: act } }, { op: 'import', columns: ['A'], rows: [['1']] }])
    seen.push(await write([bad]).then(() => 'let in', (e: Error) => e.message.replace(/^step \d+: /, '').split(':')[0]));
  await write([{ op: 'update', object: 'contact', id: bo, values: { job_title: 'Chosen' } }]);
  await call('undo', { id: done.review_id }); seen.push(await people(), (await read('segments')).map((s: any) => s.name), (await read('imports')).map((i: any) => i.status));
  return JSON.parse(JSON.stringify(seen));
}

async function checking(call: Call) {
  const seen: any[] = [], write = (ops: object[]) => call('write', { ops, meta: {} }), read = (action: string, args: object = {}) => call('read', { action, args });
  const add = async (object: string, values: object) => (await write([{ op: 'create', object, values }])).results[0].id;
  // sorted here: records added in the same instant tie on time in the demo, not in the database
  const list = async () => (await read('check')).rows.map((r: any) => [r.object, r.title, r.why, !!r.confirmed_at]).sort(), at = async (id: string) => !!(await read('record', { object: 'contact', id })).record.confirmed_at;
  const ada = await add('contact', { first_name: 'Ada', email: 'ada@x.example' }), bo = await add('contact', { first_name: 'Bo' }); await add('company', { name: 'Acme' }); seen.push(await list());
  const ok = await write([{ op: 'confirm', object: 'contact', id: bo }]); seen.push(await list(), (await read('dashboard')).check_total);
  await call('undo', { id: ok.review_id }); seen.push(await list());
  const phone = await write([{ op: 'update', object: 'contact', id: ada, values: { phone: '312 555 0101' } }]); seen.push(await at(ada));
  await write([{ op: 'update', object: 'contact', id: ada, values: { address: '1 Elm St' } }, { op: 'confirm', object: 'contact', id: ada }]);
  await call('undo', { id: phone.review_id }); seen.push(await at(ada));
  await write([{ op: 'update', object: 'contact', id: ada, values: { email: null } }]); seen.push(await at(ada), await list());
  await write([{ op: 'confirm', object: 'contact', id: bo, at: new Date(Date.now() - 500 * 864e5).toISOString() }]); seen.push(await list());
  const dup = await add('contact', { first_name: 'Bo', phone: '312 555 0103' }); await write([{ op: 'merge', object: 'contact', keep: bo, lose: dup }]); seen.push(await list());
  for (const bad of [{ op: 'confirm', object: 'deal', id: ada }, { op: 'confirm', object: 'contact', id: ada, at: 'soon' }, { op: 'confirm', object: 'contact', id: ada, at: new Date(Date.now() + 864e5).toISOString() }])
    seen.push(await write([bad]).then(() => 'let in', (e: Error) => e.message.replace(/^step \d+: /, '').split(':')[0]));
  return JSON.parse(JSON.stringify(seen));
}

test('the list of details to check answers as the database does', async () => {
  const crm = await freshCrm(), demo = createEngine(OWNER);
  const real: Call = async (fn, a: any) => (fn === 'read' ? crm.read(a.action, a.args) : fn === 'write' ? crm.write(a.ops, a.meta) : crm.undo(a.id));
  expect(await checking(async (fn, a) => demo.call(fn, a))).toEqual(await checking(real));
}, 60_000);

// the database stamps to the microsecond, the demo to the millisecond, so two saves can share one there
test('in the demo, a later confirmation stands even when both land in the same instant', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const demo = createEngine(OWNER), write = (ops: object[]) => demo.call('write', { ops, meta: {} }) as any;
    const id = write([{ op: 'create', object: 'contact', values: { first_name: 'Ada' } }]).results[0].id;
    const phone = write([{ op: 'update', object: 'contact', id, values: { phone: '312 555 0101' } }]);
    write([{ op: 'confirm', object: 'contact', id }]);
    demo.call('undo', { id: phone.review_id });
    expect((demo.call('read', { action: 'record', args: { object: 'contact', id } }) as any).record.confirmed_at).toBeTruthy();
  } finally { vi.useRealTimers(); }
});

test('import and segments answer as the database does', async () => {
  const crm = await freshCrm(), demo = createEngine(OWNER);
  const real: Call = async (fn, a: any) => (fn === 'read' ? crm.read(a.action, a.args) : fn === 'write' ? crm.write(a.ops, a.meta) : crm.undo(a.id));
  expect(await story(async (fn, a) => demo.call(fn, a))).toEqual(await story(real));
}, 60_000);

async function flows(call: Call) {
  const seen: any[] = [], write = (ops: object[], meta: object = {}) => call('write', { ops, meta }), read = (action: string, args: object = {}) => call('read', { action, args });
  const add = async (object: string, values: object) => (await write([{ op: 'create', object, values }])).results[0].id, state = async () => (await read('workflows')).map((w: any) => [w.name, w.state, w.why, w.counts]);
  const tasks = async () => (await read('list', { object: 'task', sort: [{ field: 'title' }] })).rows.map((t: any) => [t.title, t.task_type, t.source_agent, t.suggested_script, t.links_.contact?.title, t.links_.deal?.title]);
  await add('contact', { first_name: 'Early', job_title: 'VIP' });
  const [w, x, seg] = (await write([
    { op: 'create_workflow', name: 'Welcome', trigger: { on: 'added', filter: { field: 'lifecycle_stage', value: 'lead' } }, steps: [{ do: 'if', filter: { field: 'phone', op: 'not_empty' }, then: [{ do: 'task', title: 'Call {{first_name}}', task_type: 'call', suggested_script: 'From {{company.name|nowhere}}, born {{birthday}}, {{lifecycle_stage}}' }], else: [{ do: 'note', text: 'No number for {{name}}' }] }, { do: 'wait', days: 1 }, { do: 'note', text: 'x' }] },
    { op: 'create_workflow', name: 'VIPs', again: true, trigger: { on: 'matches', filter: { field: 'job_title', value: 'VIP' } }, steps: [{ do: 'update', values: { lead_status: 'connected' } }, { do: 'update', on: 'company', values: { industry: 'x' } }] },
    { op: 'create_segment', name: 'S', kind: 'static', records: [] }])).results.map((r: any) => r.id);
  await write([{ op: 'start_workflow', id: w }, { op: 'start_workflow', id: x }]);
  const ada = await add('contact', { first_name: 'Ada', lifecycle_stage: 'lead', phone: '312 555 0101', birthday: '1990-02-01' }), bo = await add('contact', { first_name: 'Bo', lifecycle_stage: 'lead' }); await add('contact', { first_name: 'Cy' });
  await write([{ op: 'update', object: 'contact', id: bo, values: { job_title: 'VIP' } }]); seen.push(await tasks(), await state());
  for (const id of [ada, bo]) seen.push((await read('timeline', { object: 'contact', id })).items.map((i: any) => [i.kind, i.by_kind, i.body]).sort());
  seen.push((await read('workflows', { id: x }))[0].runs.map((r: any) => [r.record.title, r.state, r.log.map((l: any) => [l.step, l.result, !!l.change_id])]));
  await write([{ op: 'pause_workflow', id: x }]); const won = (await read('schema')).pipelines[0].stages.find((s: any) => s.kind === 'won').id;
  const d = (await write([{ op: 'create_workflow', name: 'Won', object: 'deal', trigger: { on: 'changed', field: 'stage_id', filter: { field: 'stage_id', value: won } }, steps: [{ do: 'task', title: 'Thank {{contact.name}} for {{name}} ({{amount}}, {{stage_id}})' }, { do: 'add_to_segment', on: 'contact', segment: seg }] }])).results[0].id; await write([{ op: 'start_workflow', id: d }]);
  const deal = await add('deal', { name: 'Roof', amount: 1200.5 }); await write([{ op: 'link', a: { object: 'deal', id: deal }, b: { object: 'contact', id: ada } }]); await write([{ op: 'update', object: 'deal', id: deal, values: { stage_id: 'Won' } }]);
  seen.push(await tasks(), (await read('list', { object: 'contact', filter: { segment: seg } })).rows.map((c: any) => c.first_name));
  const say = (from: string, to: string) => ({ op: 'create_workflow', name: from, again: true, trigger: { on: 'changed', field: 'source', filter: { field: 'source', value: from } }, steps: [{ do: 'update', values: { source: to } }] });
  await write([say('Ping', 'Pong'), say('Pong', 'Ping'), { op: 'start_workflow', id: 'Ping' }, { op: 'start_workflow', id: 'Pong' }]); await add('contact', { first_name: 'Di', source: 'Ping' });
  await write([{ op: 'import', columns: ['First name', 'Lifecycle stage'], rows: Array.from({ length: 101 }, (_, i) => [`F${i}`, 'lead']) }]); seen.push(await state());
  const steps = (s: object[]) => ({ op: 'create_workflow', name: 'Bad', trigger: { on: 'added' }, steps: s });
  for (const bad of [steps([]), steps([{ do: 'dance' }]), steps([{ do: 'note', text: '{{nope}}' }]), steps([{ do: 'note', text: '{{A b}}' }]), steps([{ do: 'wait' }]), steps([{ do: 'update', values: { nope: 1 } }]), steps([{ do: 'update', on: 'task', values: { title: 'x' } }]), steps([{ do: 'if', filter: {} }]), { ...steps([{ do: 'note', text: 'x' }]), trigger: { on: 'matches' } }, { ...steps([{ do: 'note', text: 'x' }]), name: 'WON' }, { op: 'update_workflow', id: d, steps: [] }, { op: 'archive_segment', id: seg }])
    seen.push(await write([bad]).then(() => 'let in', (e: Error) => e.message.replace(/^step \d+: /, '').split(':')[0]));
  return JSON.parse(JSON.stringify(seen));
}
test('workflows run as they do in the database', async () => {
  const crm = await freshCrm(), demo = createEngine(OWNER), real: Call = async (fn, a: any) => (fn === 'read' ? crm.read(a.action, a.args) : crm.write(a.ops, a.meta));
  expect(await flows(async (fn, a) => demo.call(fn, a))).toEqual(await flows(real));
}, 60_000);

async function mail(call: Call) {
  const seen: any[] = [], write = (ops: object[], meta: object = {}) => call('write', { ops, meta }), read = (action: string, args: object = {}) => call('read', { action, args });
  const [ada, bo, cy, , seg] = (await write([...[['Ada', 'ada@x.example'], ['Bo', 'bo@x.example'], ['Cy', null], ['Di', 'ADA@x.example']].map(([first_name, email]) => ({ op: 'create', object: 'contact', values: { first_name, email, ...(first_name === 'Bo' && { no_group_email: true }) } })), { op: 'create_segment', name: 'All', filter: { field: 'first_name', op: 'not_empty' } }])).results.map((r: any) => r.id);
  await write([{ op: 'create_template', name: 'Hello', subject: 'Hi {{first_name|there}}', body: 'At {{company.name|home}}' }]);
  const id = (await write([{ op: 'create_email', template: 'HELLO', to: [ada], segments: ['all'], reply_to: 'me@x.example' }])).results[0].id;
  const look = async () => (await read('emails', { id })).map((e: any) => [e.subject, e.body, e.state, e.reply_to, e.to.map((x: any) => x.title), e.segments.map((s: any) => s.name), e.counts, e.people.map((p: any) => [p.title, p.address, p.subject, p.body, p.state])])[0];
  const bare = (p: any) => [p.total, p.left_out.map((x: any) => [x.title, x.why]), p.left_out_total, p.people.map((x: any) => [x.title, x.address, x.subject, x.body])];
  seen.push(await look(), bare(await read('email_preview', { id })), bare(await read('email_preview', { to: [bo], subject: 'a', body: 'b' })), bare(await read('email_preview', { to: [cy], subject: 'a' })));
  const yes = await write([{ op: 'update_email', id, to: [ada, bo], segments: [] }, { op: 'update', object: 'contact', id: bo, values: { no_group_email: false } }, { op: 'approve_email', id }]); seen.push(yes.results.at(-1).people, await look());
  const one = await write([{ op: 'mark_sent', id, contact: ada }]); await write([{ op: 'mark_sent', id, contact: bo, skip: true }]); seen.push((await look())[6], (await read('timeline', { object: 'contact', id: ada, kinds: ['email'] })).items.map((i: any) => [i.title, i.body, i.data.direction]));
  const no = (p: Promise<any>) => p.then(() => 'let in', (e: Error) => e.message.replace(/^step \d+: /, '').split(':')[0]);
  seen.push(await no(call('undo', { id: yes.review_id }))); await call('undo', { id: one.review_id }); seen.push(await look());
  for (const bad of [{ op: 'update_email', id, body: 'x' }, { op: 'approve_email', id }, { op: 'create_email', subject: '{{nope}}' }, { op: 'create_email', subject: 'a\nb' }, { op: 'create_email', reply_to: 'x' }, { op: 'create_template', name: 'hello' }, { op: 'create_template', name: 'x', body: 'x'.repeat(50001) }, { op: 'mark_sent', id, contact: cy }]) seen.push(await no(write([bad])));
  await write([{ op: 'create_email', segments: [seg] }]); seen.push(await no(write([{ op: 'archive_segment', id: seg }])), (await read('emails')).length);
  return JSON.parse(JSON.stringify(seen));
}
test('emails work as they do in the database', async () => {
  const crm = await freshCrm(), demo = createEngine(OWNER), real: Call = async (fn, a: any) => (fn === 'read' ? crm.read(a.action, a.args) : fn === 'undo' ? crm.undo(a.id) : crm.write(a.ops, a.meta));
  expect(await mail(async (fn, a) => demo.call(fn, a))).toEqual(await mail(real));
}, 60_000);

async function booked(call: Call) {
  const seen: any[] = [], write = (ops: object[]) => call('write', { ops, meta: {} }), read = (action: string, args: object = {}) => call('read', { action, args }), book = (action: string, args: object = {}) => call('book', { slug: 'intro', action, args });
  const no = (p: Promise<any>) => p.then(() => 'let in', (e: Error) => e.message.replace(/^step \d+: /, '').split(':')[0]), hours = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: '09:00', to: '11:10' }));
  const id = (await write([{ op: 'create_booking_page', name: 'Intro', slug: ' Intro ', hours, notice_hours: 30, days_ahead: 20, gap: 10, place: 'Here' }])).results[0].id, page = async () => (await read('booking_pages')).map((b: any) => ({ ...b, id: 0, created_at: 0, created_by: 0 }));
  seen.push(await page(), await no(book('page'))); await write([{ op: 'open_booking_page', id }]); const p = await book('page'), late = await book('page', { from: p.last_day }); seen.push(p, late);
  const who = { name: ' Rae  de Wit', email: 'RAE@x.example', phone: '312 555 0101', note: 'Roof' }; seen.push(await book('book', { ...who, at: p.times[1] }), (await book('page')).times, await no(book('book', { ...who, at: p.times[1] })));
  await book('book', { name: 'Other', email: 'rae@x.example', at: p.times[8] }); await book('book', { ...who, at: p.times[12] }); seen.push(await no(book('book', { ...who, at: p.times[16] })));
  seen.push((await read('list', { object: 'task', sort: [{ field: 'due_at' }] })).rows.map((t: any) => [t.title, t.task_type, t.due_at, t.minutes, t.place, t.description, t.source_agent, t.links_.contact?.title]), (await read('list', { object: 'contact' })).rows.map((c: any) => [c.first_name, c.last_name, c.email, c.phone, c.source]));
  for (const bad of [{ name: '' }, { name: '$who' }, { email: 'x' }, { phone: '<b>' }]) seen.push(await no(book('book', { ...who, email: 'n@x.example', at: p.times[16], ...bad })));
  for (const bad of [{ hours: [] }, { hours: [{ day: 8, from: '09:00', to: '10:00' }] }, { hours: [{ day: 1, from: '10:00', to: '09:00' }] }, { minutes: 0 }, { slug: 'a b' }, { nope: 1 }]) seen.push(await no(write([{ op: 'update_booking_page', id, ...bad }])));
  seen.push(await no(write([{ op: 'create_booking_page', name: 'x', slug: 'INTRO', hours }]))); await write([{ op: 'close_booking_page', id: 'intro' }]); seen.push(await no(book('page')), await page());
  return JSON.parse(JSON.stringify(seen), (k, v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? new Date(v).toISOString() : v));
}
test('booking pages offer the same times and make the same meetings', async () => {
  const crm = await freshCrm(), demo = createEngine(OWNER), real: Call = async (fn, a: any) => (fn === 'read' ? crm.read(a.action, a.args) : fn === 'book' ? crm.as('anon', {}, 'select crm_api.book($1, $2, $3) r', [a.slug, a.action, a.args]) : crm.write(a.ops, a.meta));
  expect(await booked(async (fn, a) => demo.call(fn, a))).toEqual(await booked(real));
}, 60_000);

async function circle(call: Call) {
  const seen: any[] = [], write = (ops: object[]) => call('write', { ops, meta: {} }), read = (action: string, args: object = {}) => call('read', { action, args }), no = (p: Promise<any>) => p.then(() => 'let in', (e: Error) => e.message.replace(/^step \d+: /, '').split(':')[0]);
  const ago = (n: number) => new Date(Date.now() - n * 864e5).toISOString(), rel = (contact: string, other: string, what: string, back?: string) => ({ op: 'relate', contact, other, what, back });
  const [ada, bo, cy] = (await write(['Ada', 'Bo', 'Cy'].map((first_name, i) => ({ op: 'create', object: 'contact', values: { first_name, keep_in_touch_days: 10 * (i + 1), birthday: `1980${ago(-i - 1).slice(4, 10)}` } })))).results.map((r: any) => r.id);
  const family = async () => Promise.all([ada, bo, cy].map(async (id) => (await read('record', { object: 'contact', id })).relations.map((r: any) => [r.title, r.is]))), touch = async () => { const t = (await read('dashboard')).touch; return { ...t, birthdays: t.birthdays.map((b: any) => ({ ...b, id: 0 })), due: t.due.map((d: any) => [d.title, d.every, !!d.last_at]) }; };
  await write([rel(ada, bo, 'mother'), rel(bo, cy, 'Coach')]); seen.push(await family(), await touch()); await write([rel(bo, ada, 'Neighbor', 'Neighbor')]); seen.push(await family());
  await write([{ op: 'log', kind: 'call', text: 'x', on: [{ object: 'contact', id: ada }, { object: 'contact', id: bo }], at: ago(25) }, { op: 'log', kind: 'note', text: 'x', on: [{ object: 'contact', id: ada }] }]); seen.push(await touch());
  seen.push(await no(write([rel(ada, ada, 'x')])), await no(write([rel(ada, bo, '')])), await no(write([{ op: 'unrelate', contact: ada, other: cy }])), await no(write([{ op: 'update', object: 'contact', id: ada, values: { keep_in_touch_days: 0 } }])));
  const m = await write([{ op: 'merge', object: 'contact', keep: ada, lose: bo }]); seen.push(await family(), (await touch()).due); await call('undo', { id: m.review_id }); seen.push(await family());
  await write([{ op: 'unrelate', contact: cy, other: bo }]); seen.push(await family(), (await read('timeline', { object: 'contact', id: cy })).items.map((i: any) => i.kind).sort());
  return JSON.parse(JSON.stringify(seen));
}
test('relations, birthdays and keeping in touch answer as the database does', async () => {
  const crm = await freshCrm(), demo = createEngine(OWNER), real: Call = async (fn, a: any) => (fn === 'read' ? crm.read(a.action, a.args) : fn === 'undo' ? crm.undo(a.id) : crm.write(a.ops, a.meta));
  expect(await circle(async (fn, a) => demo.call(fn, a))).toEqual(await circle(real));
}, 60_000);

test('the demo takes 2000 rows without freezing the page for long', () => {
  const demo = createEngine(OWNER), rows = Array.from({ length: 2000 }, (_, i) => [`F${i}`, `p${i}@x.example`, `Firm ${i % 50}`]);
  expect(demo.call('write', { ops: [{ op: 'import', columns: ['First name', 'Email', 'Company'], rows }] }).results[0]).toMatchObject({ contacts_created: 2000, companies_created: 50 });
}, 120_000);

async function calls(call: Call) {
  const seen: any[] = [], write = (ops: object[], meta: object = {}) => call('write', { ops, meta }), read = (action: string, args: object = {}) => call('read', { action, args });
  await call('manage', { action: 'add_bot', args: { name: 'Scout' } }); await call('manage', { action: 'add_bot', args: { name: 'Watcher' } });
  const [p, c, t] = (await write([{ op: 'create', object: 'contact', ref: 'p', values: { first_name: 'Rae' } }, { op: 'create', object: 'company', ref: 'c', values: { name: 'Cedar Union' } },
    { op: 'create', object: 'task', values: { title: 'Call Rae', task_type: 'call', contact_id: '$p', watch_words: ['budget', 'next year', 'C++', 'art'], cues: 'price: free', report_to: ['scout'] } }])).results.map((r: any) => r.id);
  await write([{ op: 'link', a: { object: 'contact', id: p }, b: { object: 'company', id: c } }, { op: 'follow', object: 'company', id: c, bot: 'watcher' }]);
  const record = async (object: string, id: string) => {
    const r = await read('record', { object, id }), x = r.record;
    seen.push([x.consent ?? null, (x.consent_log ?? []).map((e: any) => e.state), x.recording_consent ?? null, r.followers ?? null, r.matched?.sort((a: any, b: any) => (a.word < b.word ? -1 : 1)) ?? null, // the database keeps a list's words sorted
       (r.told ?? []).map((w: any) => [w.bot, w.why, !!w.sent_at])]);
  };
  await write([{ op: 'consent', id: t, state: 'asked' }]); const yes = await write([{ op: 'consent', id: t, state: 'agreed' }]);
  await record('task', t); await record('contact', p); await record('company', c);
  await call('undo', { id: yes.review_id }); await record('task', t); await record('contact', p);
  await write([{ op: 'update', object: 'task', id: t, values: { transcript: 'The Budgets are set. We start next year! We know C++, a start.\nBye', called_from: 'Sales line, 312 555 0151' } }, { op: 'complete_task', id: t, outcome: 'reached' }]);
  await record('task', t);
  seen.push((await read('timeline', { object: 'task', id: t })).items.map((i: any) => [i.kind, (i.data.changes ?? []).map((x: any) => x.field)]).sort());
  const other = (await write([{ op: 'create', object: 'company', values: { name: 'Cedar U' } }])).results[0].id;
  await write([{ op: 'merge', object: 'company', keep: other, lose: c }]); await record('company', other);
  await write([{ op: 'unfollow', object: 'company', id: other, bot: 'Watcher' }]); await record('company', other);
  for (const bad of [{ op: 'consent', id: t, state: 'maybe' }, { op: 'follow', object: 'task', id: t, bot: 'Scout' }, { op: 'follow', object: 'contact', id: p, bot: 'Nobody' }, { op: 'unfollow', object: 'contact', id: p, bot: 'Scout' }, { op: 'update', object: 'task', id: t, values: { consent: 'agreed' } }])
    seen.push(await write([bad]).then(() => 'let in', (e: Error) => e.message.replace(/^step \d+: /, '').split(':')[0]));
  for (const value of [[{ name: 'Sales line', number: '312 555 0151' }], [{ name: 'No number' }], 'none'])
    seen.push(await call('manage', { action: 'set', args: { key: 'call_numbers', value } }).then(() => 'let in', (e: Error) => e.message.split(':')[0]));
  seen.push((await read('schema')).call_numbers, (await read('record', { object: 'task', id: t })).record.called_from);
  return JSON.parse(JSON.stringify(seen));
}

test('calls, consent, matched words and follows answer as the database does', async () => {
  const crm = await freshCrm(), demo = createEngine(OWNER);
  const real: Call = async (fn, a: any) => (fn === 'read' ? crm.read(a.action, a.args) : fn === 'write' ? crm.write(a.ops, a.meta) : fn === 'manage' ? crm.manage(a.action, a.args) : crm.undo(a.id));
  expect(await calls(async (fn, a) => demo.call(fn, a))).toEqual(await calls(real));
}, 60_000);
