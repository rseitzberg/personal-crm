import { beforeEach, expect, test } from 'vitest';
import { freshCrm } from './db';

let crm: Awaited<ReturnType<typeof freshCrm>>, ada: string, bo: string, acme: string;
beforeEach(async () => {
  crm = await freshCrm();
  ada = await crm.make('contact', { first_name: 'Ada', email: 'ada@x.example' }); bo = await crm.make('contact', { first_name: 'Bo' });
  acme = await crm.make('company', { name: 'Acme', domain: 'acme.example' });
}, 60_000);
const ago = (n: number) => new Date(Date.now() - n * 864e5).toISOString();
const list = async () => (await crm.read('check')).rows.map((r: any) => [r.title, r.why]);
const confirm = (object: string, id: string, at?: string) => ({ op: 'confirm', object, id, ...(at && { at }) });
const update = (object: string, id: string, values: object) => ({ op: 'update', object, id, values });
/** As if the record had been here for two years. */
const age = (table: string, id: string) => crm.pg.query(`update crm.${table} set created_at = now() - interval '2 years' where id = $1`, [id]);

test('the list holds who cannot be reached and what was not confirmed for a while, and "still right" can be undone', async () => {
  expect(await list()).toEqual([['Bo', 'unreachable']]);
  await age('contacts', ada); await age('companies', acme);
  expect(await list()).toEqual([['Bo', 'unreachable'], ['Ada', 'old'], ['Acme', 'old']]); // the longest unchecked first
  const c = await crm.write([confirm('contact', bo), confirm('contact', ada), confirm('company', acme)]);
  expect(await list()).toEqual([]); expect((await crm.read('dashboard')).check_total).toBe(0);
  await crm.undo(c.review_id); expect((await list()).length).toBe(3); expect((await crm.rec('contact', ada)).confirmed_at).toBeNull();
});

test('how long counts is a setting, and a confirmation never moves back', async () => {
  await crm.write([confirm('contact', ada, ago(100)), confirm('contact', bo)]); expect(await list()).toEqual([]);
  await crm.manage('set', { key: 'check_days', value: 90 }); expect(await list()).toEqual([['Ada', 'old']]); expect((await crm.read('schema')).check_days).toBe(90);
  await crm.write([confirm('contact', ada, ago(5))]); await crm.write([confirm('contact', ada, ago(400))]); expect(await list()).toEqual([]);
  for (const bad of [0, 1.5, 'x', 4000]) await expect(crm.manage('set', { key: 'check_days', value: bad })).rejects.toThrow('bad_value');
  await expect(crm.write([confirm('contact', ada, ago(-2))])).rejects.toThrow('bad_value');
  await expect(crm.write([confirm('deal', ada)])).rejects.toThrow('bad_value');
  await crm.write([{ op: 'archive', object: 'contact', id: ada }]); await expect(crm.write([confirm('contact', ada)])).rejects.toThrow('not_found');
});

test('a new way to reach someone confirms them, losing the last one does not, and undo still works afterwards', async () => {
  const at = async (id: string) => (await crm.rec('contact', id)).confirmed_at;
  const added = await crm.write([update('contact', bo, { phone: '312 555 0101' })]); expect(await at(bo)).not.toBeNull(); expect(await list()).toEqual([]);
  await crm.undo(added.review_id); expect(await at(bo)).toBeNull(); expect(await list()).toEqual([['Bo', 'unreachable']]);
  await crm.write([update('contact', ada, { job_title: 'Chef' })]); expect(await at(ada)).toBeNull();
  // a later confirmation does not stand in the way of undoing an earlier edit, and stays
  const phone = await crm.write([update('contact', ada, { phone: '312 555 0102' })]); await crm.write([update('contact', ada, { address: '1 Elm St' })]);
  await crm.write([confirm('contact', ada)]); const last = await at(ada);
  await crm.undo(phone.review_id); expect((await crm.rec('contact', ada)).phone).toBeNull(); expect(await at(ada)).toBe(last);
  await crm.write([update('contact', ada, { email: null })]); expect(await at(ada)).toBeNull(); expect(await list()).toContainEqual(['Ada', 'unreachable']);
});

test('a merge does not count as checking', async () => {
  const dup = await crm.make('contact', { first_name: 'Bo', phone: '312 555 0103' });
  const m = await crm.write([{ op: 'merge', object: 'contact', keep: bo, lose: dup }]);
  expect((await crm.rec('contact', bo)).confirmed_at).toBeNull();
  await crm.undo(m.review_id); expect(await list()).toEqual([['Bo', 'unreachable']]);
});

test('a bot reads the same list and fixes it, with the usual log and undo', async () => {
  const key = (await crm.manage('add_bot', { name: 'Scout' })).key;
  expect((await crm.bot(key, 'check')).rows).toMatchObject([{ id: bo, object: 'contact', why: 'unreachable', title: 'Bo' }]);
  const fix = await crm.bot(key, 'submit', { reason: 'Found on the company page', ops: [update('contact', bo, { email: 'bo@x.example' })] });
  expect(fix.status).toBe('approved'); expect((await crm.bot(key, 'check')).total).toBe(0);
  await crm.undo(fix.review_id); expect((await crm.bot(key, 'check')).total).toBe(1);
  expect((await crm.bot(key, 'submit', { reason: 'Checked today', ops: [confirm('contact', bo)] })).status).toBe('approved');
  expect((await crm.bot(key, 'check', { object: 'company' })).total).toBe(0);
});
