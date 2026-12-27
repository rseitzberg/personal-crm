import { describe, expect, test } from 'vitest';
import { createEngine } from '../web/src/demo/engine';
import { OWNER, freshCrm } from './db';

// Every test runs twice: on the database, and on the demo's stand-in for it.
type Side = { read(a: string, p?: object): Promise<any>; write(ops: object[]): Promise<any>; undo(id: string): Promise<any> };
const sides: [string, () => Promise<Side>][] = [
  ['database', freshCrm],
  ['demo', async () => { const e = createEngine(OWNER), call = async (fn: string, a: object) => e.call(fn, a); return { read: (action, args = {}) => call('read', { action, args }), write: (ops) => call('write', { ops, meta: {} }), undo: (id) => call('undo', { id }) }; }],
];
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
/** The same day in a leap year, so that February 29 works. */
const back = (d: string, year: number) => `${year}${d.slice(4)}`;

describe.each(sides)('%s', (_, start) => {
  const person = async (crm: Side, first_name: string) => (await crm.write([{ op: 'create', object: 'contact', values: { first_name } }])).results[0].id as string;
  const dates = async (crm: Side, id: string) => (await crm.read('record', { object: 'contact', id })).dates;

  test('a date is kept once per name, shows on Home when it is near, and can be undone', async () => {
    const crm = await start(), ada = await person(crm, 'Ada'), { date } = await crm.read('dashboard'), near = plus(date, 5), coming = async () => (await crm.read('dashboard')).touch.dates;
    const set = (what: string, on: string, more = {}) => crm.write([{ op: 'set_date', contact: ada, what, on, ...more }]);
    const c = await set('Anniversary', back(near, 2012));
    expect(await dates(crm, ada)).toEqual([{ what: 'Anniversary', on: back(near, 2012), yearly: true }]);
    expect(await coming()).toEqual([{ id: ada, title: 'Ada', phone: null, what: 'Anniversary', on: near, years: Number(near.slice(0, 4)) - 2012 }]);
    expect((await crm.read('timeline', { object: 'contact', id: ada })).items[0].data.changes[0]).toMatchObject({ label: 'Anniversary', from: null, to: back(near, 2012) });
    await crm.undo(c.review_id); expect(await dates(crm, ada)).toEqual([]);
    await set('Anniversary', back(plus(date, 60), 2012)); expect(await coming()).toEqual([]);
    await set('anniversary', near); expect(await dates(crm, ada)).toEqual([{ what: 'anniversary', on: near, yearly: true }]); expect((await coming())[0].years).toBe(0);
    await crm.write([{ op: 'remove_date', contact: ada, what: 'Anniversary' }]); expect(await dates(crm, ada)).toEqual([]);
    await set('Starts a new job', plus(date, 3), { yearly: false }); await set('Moved', plus(date, -3), { yearly: false }); await set('Far', plus(date, 15), { yearly: false });
    expect((await coming()).map((x: any) => x.what)).toEqual(['Starts a new job']);
    for (const on of ['2012-02-30', '14 June', '', undefined]) await expect(set('X', on as string)).rejects.toThrow('bad_value');
    await expect(set(' ', near)).rejects.toThrow('bad_value'); await expect(crm.write([{ op: 'remove_date', contact: ada, what: 'Nope' }])).rejects.toThrow('not_found');
  });

  test('a merge carries dates over; the one that stays keeps its own', async () => {
    const crm = await start(), ada = await person(crm, 'Ada'), bo = await person(crm, 'Bo'), set = (contact: string, what: string, on: string) => ({ op: 'set_date', contact, what, on });
    await crm.write([set(ada, 'Anniversary', '2012-01-01'), set(bo, 'anniversary', '2013-01-01'), set(bo, 'Name day', '2000-05-05')]);
    const m = await crm.write([{ op: 'merge', object: 'contact', keep: ada, lose: bo }]);
    expect((await dates(crm, ada)).map((d: any) => [d.what, d.on])).toEqual([['Name day', '2000-05-05'], ['Anniversary', '2012-01-01']]);
    await crm.undo(m.review_id); expect(await dates(crm, bo)).toHaveLength(2); expect(await dates(crm, ada)).toHaveLength(1);
  });

  test('a pipeline that is not sales has its own words and stays out of the sales figures', async () => {
    const crm = await start(), pipe = async (name: string) => (await crm.read('schema')).pipelines.find((p: any) => p.name === name), kinds = (p: any) => p.stages.map((s: any) => [s.name, s.kind]);
    const c = await crm.write([{ op: 'create_pipeline', name: 'House', sales: false, item: 'Project', stages: ['Idea', 'Under way'] }]);
    const p = await pipe('House'); expect(p).toMatchObject({ sales: false, item: 'Project' }); expect(kinds(p)).toEqual([['Idea', 'open'], ['Under way', 'open'], ['Done', 'won'], ['Dropped', 'lost']]);
    await crm.undo(c.review_id); expect(await pipe('House')).toBeUndefined();
    await crm.write([{ op: 'create_pipeline', name: 'Talks', sales: false, stages: ['Idea', { name: 'Agreed', kind: 'won' }, 'Cancelled'] }]); expect(kinds(await pipe('Talks'))).toEqual([['Idea', 'open'], ['Agreed', 'won'], ['Cancelled', 'lost']]);
    expect(await pipe('Sales')).toMatchObject({ sales: true, item: null });
    const deal = (name: string, pipeline_id: string, stage_id: string, amount?: number) => ({ op: 'create', object: 'deal', values: { name, pipeline_id, stage_id, ...(amount && { amount }) } });
    await crm.write([deal('Boiler', 'Sales', 'New', 100), deal('Sold', 'Sales', 'Won', 5), deal('Panel', 'Talks', 'Idea', 900), deal('Both', 'Talks', 'Agreed')]);
    let d = await crm.read('dashboard');
    expect(d.pipeline).toEqual([{ pipeline: 'Sales', stage: 'New', currency: 'USD', deals: 1, value: 100 }]); expect(d.other_pipelines).toEqual([{ pipeline: 'Talks', stage: 'Idea', deals: 1 }]);
    expect(d.reports.conversion).toMatchObject({ won: 1, lost: 0 });
    const u = await crm.write([{ op: 'update_pipeline', id: (await pipe('Talks')).id, sales: true, item: 'Talk' }]);
    d = await crm.read('dashboard'); expect(d.other_pipelines).toEqual([]); expect(d.reports.conversion.won).toBe(2); expect((await pipe('Talks')).item).toBe('Talk');
    await crm.undo(u.review_id); expect(await pipe('Talks')).toMatchObject({ sales: false, item: null });
    await expect(crm.write([{ op: 'create_pipeline', name: 'Long', item: 'x'.repeat(31) }])).rejects.toThrow('bad_value');
  });
});

test('reports: a pipeline asked for by id counts, sales or not; bots can set dates', async () => {
  const crm = await freshCrm(), ada = await crm.make('contact', { first_name: 'Ada' });
  await crm.write([{ op: 'create_pipeline', name: 'Talks', sales: false }, { op: 'create', object: 'deal', values: { name: 'X', pipeline_id: 'Talks', stage_id: 'Done' } }]);
  const id = (await crm.read('schema')).pipelines.find((p: any) => p.name === 'Talks').id;
  for (const metric of ['conversion', 'velocity']) { expect((await crm.read('report', { metric })).result.won).toBe(0); expect((await crm.read('report', { metric, pipeline_id: id })).result.won).toBe(1); }
  await expect(crm.read('report', {})).rejects.toThrow('unknown_metric'); await expect(crm.read('report', { metric: 'x' })).rejects.toThrow('unknown_metric');
  const { key } = await crm.manage('add_bot', { name: 'Scout' });
  expect((await crm.bot(key, 'submit', { reason: 'x', ops: [{ op: 'set_date', contact: ada, what: 'Anniversary', on: '2012-06-14' }] })).status).toBe('approved');
});
