import { beforeEach, expect, test } from 'vitest';
import { freshCrm } from './db';

let crm: Awaited<ReturnType<typeof freshCrm>>, ada: string, bo: string;
beforeEach(async () => { crm = await freshCrm(); ada = await crm.make('contact', { first_name: 'Ada' }); bo = await crm.make('contact', { first_name: 'Bo' }); }, 60_000);
const family = async (id: string) => (await crm.read('record', { object: 'contact', id })).relations.map((r: any) => [r.title, r.is]);
const relate = (contact: string, other: string, what: string, back?: string) => ({ op: 'relate', contact, other, what, ...(back && { back }) });
const ago = (n: number) => new Date(Date.now() - n * 864e5).toISOString();

test('people can be related, once per pair, seen from both sides, and it can be undone', async () => {
  const c = await crm.write([relate(ada, bo, 'Mother')]); expect(await family(ada)).toEqual([['Bo', 'Mother']]); expect(await family(bo)).toEqual([['Ada', 'Child']]);
  await crm.write([relate(bo, ada, 'Godfather')]); expect(await family(bo)).toEqual([['Ada', 'Godfather']]); expect(await family(ada)).toEqual([['Bo', 'Godfather of']]);
  await expect(crm.undo(c.review_id)).rejects.toThrow('changed_since');
  const gone = await crm.write([{ op: 'unrelate', contact: ada, other: bo }]); expect(await family(ada)).toEqual([]); await crm.undo(gone.review_id); expect(await family(ada)).toHaveLength(1);
  await expect(crm.write([relate(ada, ada, 'Friend')])).rejects.toThrow('bad_link'); await expect(crm.write([relate(ada, bo, ' ')])).rejects.toThrow('bad_value');
  await crm.write([{ op: 'create', object: 'contact', ref: 'n', values: { first_name: 'Cy' } }, relate(ada, '$n', 'Landlord', 'Tenant')]); expect(await family(ada)).toContainEqual(['Cy', 'Landlord']);
});

test('a merge carries relations over', async () => {
  const cy = await crm.make('contact', { first_name: 'Cy' }); await crm.write([relate(bo, cy, 'Friend'), relate(ada, bo, 'Sister')]);
  const m = await crm.write([{ op: 'merge', object: 'contact', keep: ada, lose: bo }]); expect(await family(ada)).toEqual([['Cy', 'Friend']]);
  await crm.undo(m.review_id); expect(await family(bo)).toEqual([['Ada', 'Sibling'], ['Cy', 'Friend']]);
});

test('home says who to be in touch with, and whose birthday is near', async () => {
  const touch = async () => (await crm.read('dashboard')).touch, on = [{ object: 'contact', id: ada }];
  await crm.write([{ op: 'update', object: 'contact', id: ada, values: { keep_in_touch_days: 30 } }]); expect((await touch()).due).toEqual([]);
  await crm.write([{ op: 'log', kind: 'call', text: 'Hi', on, at: ago(40) }, { op: 'log', kind: 'note', text: 'Likes tea', on }]); expect((await touch()).due).toMatchObject([{ title: 'Ada', every: 30 }]);
  const t = await crm.make('task', { title: 'Call Ada', task_type: 'call', contact_id: ada }); await crm.write([{ op: 'complete_task', id: t }]); expect(await touch()).toMatchObject({ due: [], due_total: 0 });
  await expect(crm.write([{ op: 'update', object: 'contact', id: ada, values: { keep_in_touch_days: 0 } }])).rejects.toThrow('bad_value');
  const today = (await crm.read('dashboard')).date as string, year = Number(today.slice(0, 4)), near = new Date(Date.parse(`${today}T12:00:00Z`) + 3 * 864e5).toISOString().slice(0, 10), past = new Date(Date.parse(`${today}T12:00:00Z`) - 864e5).toISOString().slice(0, 10);
  const born = (d: string) => (d.slice(5) === '02-29' ? `1984-02-29` : `1980${d.slice(4)}`);
  await crm.write([{ op: 'update', object: 'contact', id: ada, values: { birthday: born(near) } }, { op: 'update', object: 'contact', id: bo, values: { birthday: born(past) } }]);
  expect((await touch()).birthdays).toEqual([{ id: ada, title: 'Ada', phone: null, on: near, turns: Number(near.slice(0, 4)) - Number(born(near).slice(0, 4)) }]); expect(year).toBeGreaterThan(2000);
});

test('a bot can say how people are related', async () => {
  const key = (await crm.manage('add_bot', { name: 'Scout' })).key; expect((await crm.bot(key, 'submit', { reason: 'x', ops: [relate(ada, bo, 'Partner')] })).status).toBe('approved'); expect(await family(bo)).toEqual([['Ada', 'Partner']]);
});
