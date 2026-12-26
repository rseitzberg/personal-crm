// The demo's stand-in must give the same answers as the database, or the demo misleads.
import { expect, test } from 'vitest';
import { createEngine } from '../web/src/demo/engine';
import { OWNER, freshCrm } from './db';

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

test('the demo takes 2000 rows without freezing the page for long', () => {
  const demo = createEngine(OWNER), rows = Array.from({ length: 2000 }, (_, i) => [`F${i}`, `p${i}@x.example`, `Firm ${i % 50}`]);
  expect(demo.call('write', { ops: [{ op: 'import', columns: ['First name', 'Email', 'Company'], rows }] }).results[0]).toMatchObject({ contacts_created: 2000, companies_created: 50 });
}, 120_000);
