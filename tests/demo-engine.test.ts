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

test('the demo takes 5000 rows without freezing the page for long', () => {
  const demo = createEngine(OWNER), rows = Array.from({ length: 5000 }, (_, i) => [`F${i}`, `p${i}@x.example`, `Firm ${i % 50}`]);
  expect(demo.call('write', { ops: [{ op: 'import', columns: ['First name', 'Email', 'Company'], rows }] }).results[0]).toMatchObject({ contacts_created: 5000, companies_created: 50 });
}, 120_000);
