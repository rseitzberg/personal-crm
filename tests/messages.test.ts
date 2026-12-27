import { describe, expect, test } from 'vitest';
import { createEngine } from '../web/src/demo/engine';
import { OWNER, freshCrm } from './db';

// Every test runs twice: on the database, and on the demo's stand-in for it.
type Side = { read(a: string, p?: object): Promise<any>; write(ops: object[]): Promise<any>; undo(id: string): Promise<any> };
const sides: [string, () => Promise<Side>][] = [
  ['database', freshCrm],
  ['demo', async () => { const e = createEngine(OWNER), call = async (fn: string, a: object) => e.call(fn, a); return { read: (action, args = {}) => call('read', { action, args }), write: (ops) => call('write', { ops, meta: {} }), undo: (id) => call('undo', { id }) }; }],
];

describe.each(sides)('%s', (_, start) => {
  const person = async (crm: Side, first_name: string, more = {}) => (await crm.write([{ op: 'create', object: 'contact', values: { first_name, ...more } }])).results[0].id as string;
  const log = (id: string, kind: string, text: string, more = {}) => ({ op: 'log', kind, text, on: [{ object: 'contact', id }], ...more });

  test('texts and social media messages are kept, checked, undone and taken off', async () => {
    const crm = await start(), ada = await person(crm, 'Ada'), said = async () => (await crm.read('timeline', { kinds: ['text', 'social'] })).items;
    const c = await crm.write([log(ada, 'text', 'On my way', { direction: 'out' }), log(ada, 'social', 'Hello', { network: ' WhatsApp ', direction: 'in' })]);
    expect((await said()).map((a: any) => [a.kind, a.body, a.data])).toEqual([['social', 'Hello', { network: 'WhatsApp', direction: 'in' }], ['text', 'On my way', { direction: 'out' }]]);
    expect((await crm.read('list', { object: 'contact', filter: { and: [{ field: 'last_activity_at', op: 'not_empty' }] } })).total).toBe(1);
    await crm.undo(c.review_id); expect(await said()).toEqual([]);
    const again = await crm.write([log(ada, 'text', 'Hi')]); await crm.write([{ op: 'retract', id: again.results[0].activity }]); expect(await said()).toEqual([]);
    for (const bad of [log(ada, 'social', 'Hi'), log(ada, 'social', 'Hi', { network: ' ' }), log(ada, 'text', 'Hi', { network: 'WhatsApp' }), log(ada, 'text', ''), log(ada, 'text', 'Hi', { direction: 'up' }), log(ada, 'fax', 'Hi'), log(ada, 'social', 'Hi', { network: 'x'.repeat(41) })])
      await expect(crm.write([bad])).rejects.toThrow('bad_value');
  });

  test('a message counts as being in touch, a note does not', async () => {
    const crm = await start(), late = async () => (await crm.read('dashboard')).touch.due.map((x: any) => x.title), old = new Date(Date.now() - 40 * 864e5).toISOString();
    for (const [name, kind, more] of [['Ada', 'text', {}], ['Bo', 'social', { network: 'Instagram' }], ['Cy', 'note', {}]] as const) {
      const id = await person(crm, name, { keep_in_touch_days: 7 }); await crm.write([log(id, 'call', 'Long ago', { at: old })]); expect(await late()).toContain(name);
      await crm.write([log(id, kind, 'Hello', more)]); expect((await late()).includes(name)).toBe(kind === 'note');
    }
  });

  test('older activity comes in parts, without gaps or repeats', async () => {
    const crm = await start(), ada = await person(crm, 'Ada'), at = '2026-01-05T10:00:00Z';
    await crm.write([1, 2, 3, 4, 5].map((n) => log(ada, 'text', `m${n}`, { at: n === 5 ? '2026-01-04T10:00:00Z' : at })));
    const got: string[] = []; let from = {};
    for (;;) { const { items, more } = await crm.read('timeline', { kinds: ['text'], limit: 2, ...from }); got.push(...items.map((a: any) => a.body)); if (!more) break; from = { before: items.at(-1).at, before_seq: items.at(-1).seq }; }
    expect(got).toEqual(['m4', 'm3', 'm2', 'm1', 'm5']);
  });
});

test('a bot can log a text and a social media message, and they count as being in touch', async () => {
  const crm = await freshCrm(), ada = await crm.make('contact', { first_name: 'Ada', keep_in_touch_days: 7 }), { key } = await crm.manage('add_bot', { name: 'Scout' }), on = [{ object: 'contact', id: ada }], due = async () => (await crm.read('dashboard')).touch.due.length;
  await crm.write([{ op: 'log', kind: 'call', text: 'Long ago', at: new Date(Date.now() - 40 * 864e5).toISOString(), on }]); expect(await due()).toBe(1);
  const r = await crm.bot(key, 'submit', { reason: 'x', ops: [{ op: 'log', kind: 'text', text: 'On my way', on }, { op: 'log', kind: 'social', network: 'WhatsApp', text: 'See you there', on }] });
  expect(r.status).toBe('approved'); expect(await due()).toBe(0);
  expect((await crm.read('news')).items[0].told.map((t: any) => t.did)).toEqual(['text', 'social']);
});
