import { beforeEach, describe, expect, test } from 'vitest';
import { freshCrm } from './db';

let crm: Awaited<ReturnType<typeof freshCrm>>;
beforeEach(async () => { crm = await freshCrm(); }, 60_000);
const run = async (columns: string[], rows: (string | null)[][], more: object = {}, meta: object = {}) => {
  const r = await crm.write([{ op: 'import', name: 'Test', columns, rows, ...more }], meta);
  return { ...r.results[0], status: r.status, review_id: r.review_id };
};
const list = async (object: string, more: object = {}) => (await crm.read('list', { object, ...more })).rows;

describe('import', () => {
  test('columns are matched by their headings', async () => {
    const guess = (columns: string[]) => crm.read('import_map', { columns });
    expect(await guess(['First Name', 'Last Name', 'E-mail 1 - Value', 'E-mail 2 - Value', 'Phone 1 - Value', 'Organization Name', 'Organization Title', 'Notes', 'Labels']))
      .toEqual(['contact.first_name', 'contact.last_name', 'contact.email', 'contact.more_emails', 'contact.phone', 'company.name', 'contact.job_title', 'contact.note', null]);
    expect(await guess(['Name', 'Domain', 'Phone', 'Industry'])).toEqual(['company.name', 'company.domain', 'company.phone', 'company.industry']);
    await crm.write([{ op: 'create_field', object: 'contact', label: 'Shoe size', type: 'number' }]);
    expect(await guess(['Name', 'Email', 'shoe size', 'Email'])).toEqual(['contact.full_name', 'contact.email', 'contact.shoe_size', 'contact.more_emails']);
  });

  test('people and companies from one file, linked, and the same file twice changes nothing', async () => {
    const cols = ['Name', 'Email', 'Phone', 'Company', 'Website', 'Notes'], rows = [['Ada Byron Lane', 'ADA@x.example', '312 555 0101', 'Lane Ltd', 'https://www.lane.example/a', 'Met in May'], ['Bo Finn', 'bo@x.example', '', 'Lane Ltd', '', ''], ['Only Name', '', '', '', '', ''], ['', '', '', '', '', '']];
    const a = await run(cols, rows);
    expect(a).toMatchObject({ rows_processed: 3, records_created: 4, contacts_created: 3, companies_created: 1, records_updated: 0, associations_created: 2, error_count: 0 });
    const ada = (await list('contact', { q: 'ada' }))[0];
    expect(ada).toMatchObject({ first_name: 'Ada Byron', last_name: 'Lane', email: 'ada@x.example', links_: { company: { title: 'Lane Ltd' } } });
    expect((await list('company'))[0].domain).toBe('lane.example');
    expect(await run(cols, rows)).toMatchObject({ rows_processed: 3, records_created: 0, records_updated: 0, associations_created: 0 });
    expect((await crm.read('timeline', { object: 'contact', id: ada.id, kinds: ['note'] })).items).toHaveLength(1);
    // the feed shows the import, not every row of it
    expect((await crm.read('timeline', {})).items.map((i: any) => i.kind)).toEqual(['imported', 'imported']);
  });

  test('updates, protected fields, and second addresses are never lost', async () => {
    const id = await crm.make('contact', { first_name: 'Ada', last_name: 'Lane', email: 'ada@x.example', phone: '312 555 0101', job_title: 'Boss' });
    await run(['First name', 'Email', 'Phone', 'Job title', 'Address'], [['Ada', 'ada@x.example', '312 555 0202', 'Clerk', '1 Elm St']], { keep: ['contact.job_title', 'contact.address'] });
    expect(await crm.rec('contact', id)).toMatchObject({ job_title: 'Boss', address: '1 Elm St', phone: '312 555 0202', more_phones: ['312 555 0101'], last_name: 'Lane' });
    await run(['Email', 'Phone'], [['new@x.example', '(312) 555-0202']], { keep: true });
    expect(await crm.rec('contact', id)).toMatchObject({ email: 'ada@x.example', more_emails: ['new@x.example'], phone: '312 555 0202' });
    expect(await run(['Email', 'Job title'], [['new@x.example', 'Clerk'], ['fresh@x.example', 'Clerk']], { update_existing: false })).toMatchObject({ records_created: 1, records_updated: 0, rows_already_here: 1 });
    expect((await crm.rec('contact', id)).job_title).toBe('Boss');
  });

  test('bad cells and bad rows are named, and the rest gets in', async () => {
    await crm.make('contact', { first_name: 'Same', email: 'same@x.example' }); await crm.make('contact', { first_name: 'Same', email: 'same@x.example' });
    const r = await run(['First name', 'Email', 'Birthday', 'Lifecycle stage'], [['Good', 'good@x.example', '1990-02-01', 'Lead'], ['Odd', 'not-an-email', '1990-02-01', 'Wizard'], ['', '', '1990-02-01', ''], ['Same', 'same@x.example', '', '']]);
    expect(r).toMatchObject({ rows_processed: 4, records_created: 2, rows_failed: 2, error_count: 4 });
    expect(r.errors.map((e: any) => [e.row, e.column])).toEqual(expect.arrayContaining([[3, 'Email'], [3, 'Lifecycle stage'], [4, undefined], [5, undefined]]));
    expect(await list('contact', { q: 'odd' })).toMatchObject([{ first_name: 'Odd', email: null, birthday: '1990-02-01' }]);
    await expect(run(['A', 'B'], [['1', '2']])).rejects.toThrow('bad_map');
    await expect(run(['A', 'B'], [['1', '2']], { map: ['contact.email', 'contact.email'] })).rejects.toThrow('two columns');
    await expect(run(['A'], [['1']], { map: ['contact.nope'] })).rejects.toThrow('bad_map');
  });

  test('checking first saves nothing', async () => {
    expect(await run(['First name'], [['A'], ['B']], {}, { dry_run: true })).toMatchObject({ status: 'preview', records_created: 2 });
    expect(await list('contact')).toEqual([]); expect(await crm.read('imports')).toEqual([]); expect(await crm.read('changes')).toEqual([]);
  });

  test('undo takes a whole import back, except what was edited since', async () => {
    const old = await crm.make('contact', { first_name: 'Old', email: 'old@x.example', job_title: 'Before' });
    const r = await run(['First name', 'Email', 'Job title', 'Company'], [['Old', 'old@x.example', 'After', 'Firm'], ['New', 'new@x.example', 'Clerk', 'Firm'], ['Kept', 'kept@x.example', '', '']], { segment: 'From the file' });
    expect((await crm.read('segments'))[0]).toMatchObject({ name: 'From the file', kind: 'static', member_count: 3 });
    await crm.write([{ op: 'update', object: 'contact', id: (await list('contact', { q: 'kept' }))[0].id, values: { job_title: 'Chosen' } }]);
    await crm.undo(r.review_id);
    expect((await list('contact')).map((c: any) => c.first_name)).toEqual(['Kept', 'Old']);
    expect(await crm.rec('contact', old)).toMatchObject({ job_title: 'Before', links_: { company: null } });
    expect(await list('company')).toEqual([]); expect(await crm.read('segments')).toEqual([]);
    expect(await crm.read('imports')).toMatchObject([{ status: 'undone' }]);
  });

  test('a bot\'s big import waits, with its totals, and a small one saves', async () => {
    const { key } = await crm.manage('add_bot', { name: 'Scout' });
    const send = (n: number) => crm.bot(key, 'submit', { reason: 'x', ops: [{ op: 'import', columns: ['First name', 'Email'], rows: Array.from({ length: n }, (_, i) => [`P${n}-${i}`, `p${n}-${i}@x.example`]) }] });
    expect(await send(3)).toMatchObject({ status: 'approved' });
    const big = await send(30);
    expect(big).toMatchObject({ status: 'pending', waits_for: ['big_batch'], results: [{ records_created: 30 }] });
    const c = await crm.read('change', { id: big.review_id }); expect(c.import.records_created).toBe(30); expect(c.ops[0].rows).toBeUndefined();
    expect(await list('contact')).toHaveLength(3);
    await crm.decide(big.review_id, true);
    expect(await list('contact')).toHaveLength(33);
    await crm.manage('set', { key: 'approval', value: { details: 'auto', notes: 'auto', tasks: 'auto', links: 'ask', structure: 'auto' } });
    expect((await send(2)).status).toBe('pending');
    await expect(crm.bot(key, 'submit', { ops: [{ op: 'import', columns: ['Email'], rows: [['a@x.example']] }, { op: 'create', object: 'contact', values: { first_name: 'A' } }] })).rejects.toThrow('on its own');
  });

  test('a file of 2000 people', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => [`First${i}`, `Last${i}`, `p${i}@x.example`, `312 55${String(i).padStart(5, '0')}`, `Firm ${i % 100}`]);
    expect(await run(['First name', 'Last name', 'Email', 'Phone', 'Company'], rows)).toMatchObject({ contacts_created: 2000, companies_created: 100, associations_created: 2000, error_count: 0 });
  }, 60_000);
});

describe('segments', () => {
  const lead = { field: 'lifecycle_stage', value: 'lead' };
  test('active ones follow the records, static ones stay as they were', async () => {
    const a = await crm.make('contact', { first_name: 'A', lifecycle_stage: 'lead' }), b = await crm.make('contact', { first_name: 'B', lifecycle_stage: 'customer' });
    expect((await crm.read('segment_preview', { object: 'contact', filter: lead })).total).toBe(1);
    const r = await crm.write([{ op: 'create_segment', name: 'Leads', object: 'contact', filter: lead }, { op: 'create_segment', name: 'Leads in May', object: 'contact', kind: 'static', filter: lead }]);
    const [act, stat] = r.results.map((x: any) => x.id);
    await crm.write([{ op: 'update', object: 'contact', id: a, values: { lifecycle_stage: 'customer' } }, { op: 'update', object: 'contact', id: b, values: { lifecycle_stage: 'lead' } }]);
    const names = async (segment: string, more: object[] = []) => (await list('contact', { filter: { and: [{ segment }, ...more] } })).map((c: any) => c.first_name);
    expect(await names(act)).toEqual(['B']); expect(await names(stat)).toEqual(['A']); expect(await names('leads')).toEqual(['B']);
    expect((await crm.read('record', { object: 'contact', id: a })).segments).toMatchObject([{ name: 'Leads in May' }]);
    const add = await crm.write([{ op: 'segment_add', id: stat, records: [b] }]); expect(await names(stat)).toEqual(['A', 'B']);
    await crm.undo(add.review_id); expect(await names(stat)).toEqual(['A']);
    const cut = await crm.write([{ op: 'segment_remove', id: stat, records: [a] }]); expect(await names(stat)).toEqual([]);
    await crm.undo(cut.review_id); expect(await names(stat)).toEqual(['A']);
    await expect(crm.write([{ op: 'segment_add', id: act, records: [a] }])).rejects.toThrow('fills itself');
    // built on another, joined with a saved view, and never in a circle
    const top = (await crm.write([{ op: 'create_segment', name: 'Top', filter: { and: [{ segment: act }, { field: 'first_name', value: 'B' }] } }])).results[0].id;
    expect(await names(top)).toEqual(['B']);
    await expect(crm.write([{ op: 'update_segment', id: act, filter: { segment: top } }])).rejects.toThrow('too deep');
    await expect(crm.write([{ op: 'archive_segment', id: act }])).rejects.toThrow('in_use');
    await expect(crm.write([{ op: 'create_segment', name: 'LEADS', filter: lead }])).rejects.toThrow('already a segment');
    await expect(crm.write([{ op: 'create_segment', name: 'x', filter: { field: 'nope', value: 1 } }])).rejects.toThrow('unknown_field');
    await expect(crm.write([{ op: 'create_segment', name: 'x', kind: 'active' }])).rejects.toThrow('at least one rule');
  });

  test('merging and archiving keep the membership right', async () => {
    const a = await crm.make('contact', { first_name: 'A' }), b = await crm.make('contact', { first_name: 'B' });
    const s = (await crm.write([{ op: 'create_segment', name: 'S', records: [b] }])).results[0].id;
    await crm.write([{ op: 'merge', object: 'contact', keep: a, lose: b }]);
    expect((await list('contact', { filter: { segment: s } })).map((c: any) => c.id)).toEqual([a]);
    await crm.write([{ op: 'archive', object: 'contact', id: a }]);
    expect((await crm.read('segments', { id: s }))[0].member_count).toBe(0);
  });
});
