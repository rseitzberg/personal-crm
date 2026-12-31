// A call, there and back: a bot asks for it, the owner makes it, the bots hear how it went.
import { expect, test } from 'vitest';
import { TOOLS } from '../supabase/functions/crm/tools';
import { freshCrm } from './db';

const bots = async () => {
  const c = await freshCrm();
  const key = async (name: string) => (await c.manage('add_bot', { name })).key as string;
  const scout = await key('Scout'), sales = await key('Sales bot'), watch = await key('Watcher');
  const call = async (name: string, k: string, args: object) => { const t = TOOLS.find((x) => x.name === name)!, [action, a] = t.run(args); const r = await c.bot(k, action, a); return t.shape ? t.shape(r, args) : r; };
  return { ...c, scout, sales, watch, call };
};
const plan = { source_ref: 'qp:task:1', asked_by: 'Scout', reason: 'They asked for a price', company: { name: 'Cedar Union', website: 'cedar.example', industry: 'Associations' },
  person: { name: 'Rae Imber', role: 'Director', phone: '312 555 0142', email: 'rae@cedar.example', address: '1 Elm Street' },
  watch_words: ['budget', 'next year', 'C++'], watch_notes: 'Who decides', cues: ['price: Say the survey is free'], questions: ['Who signs?', 'By when?'], report_to: ['sales BOT'] };

test('a bot plans a call with every field it knows, at a time or in the queue', async () => {
  const c = await bots(), r = await c.call('crm_plan_call', c.scout, plan);
  const person = await c.rec('contact', r.person_id), task = await c.rec('task', r.call_id);
  expect(person).toMatchObject({ first_name: 'Rae', last_name: 'Imber', job_title: 'Director', address: '1 Elm Street' });
  expect(task).toMatchObject({ due_at: null, source_agent: 'Scout', cues: 'price: Say the survey is free', questions: 'Who signs?\nBy when?' });
  expect([...task.watch_words].sort()).toEqual(['C++', 'budget', 'next year']);
  const later = await c.call('crm_plan_call', c.scout, { ...plan, source_ref: 'qp:task:2', due: '2027-01-05T10:00:00-06:00' });
  expect(new Date((await c.rec('task', later.call_id)).due_at).toISOString()).toBe('2027-01-05T16:00:00.000Z');
});

test('consent is the owner\'s to record, is kept with its history, and shows on the person', async () => {
  const c = await bots(), r = await c.call('crm_plan_call', c.scout, plan), id = r.call_id;
  await c.write([{ op: 'consent', id, state: 'asked' }]); await c.write([{ op: 'consent', id, state: 'agreed' }]);
  expect((await c.rec('contact', r.person_id)).recording_consent).toBe('yes');
  const gone = await c.write([{ op: 'consent', id, state: 'withdrawn' }]);
  const t = await c.rec('task', id);
  expect(t.consent).toBe('withdrawn'); expect(t.consent_log.map((x: any) => x.state)).toEqual(['asked', 'agreed', 'withdrawn']);
  expect((await c.rec('contact', r.person_id)).recording_consent).toBe('withdrawn');
  await c.undo(gone.review_id);
  expect((await c.rec('task', id)).consent).toBe('agreed'); expect((await c.rec('contact', r.person_id)).recording_consent).toBe('yes');
  await expect(c.bot(c.scout, 'submit', { ops: [{ op: 'consent', id, state: 'agreed' }] })).rejects.toThrow(/not_allowed/);
  await expect(c.bot(c.scout, 'submit', { ops: [{ op: 'update', object: 'task', id, values: { consent: 'agreed' } }] })).rejects.toThrow(/read_only/);
});

test('the result goes to the bot that asked, the ones named and the ones following, once each', async () => {
  const c = await bots(), r = await c.call('crm_plan_call', c.scout, plan), id = r.call_id;
  await c.bot(c.watch, 'submit', { ops: [{ op: 'follow', object: 'company', id: r.company_id }] });
  await expect(c.bot(c.watch, 'submit', { ops: [{ op: 'follow', object: 'company', id: r.company_id, bot: 'Scout' }] })).rejects.toThrow(/itself/);
  expect((await c.rec('task', id)).consent_log).toEqual([]);
  expect((await c.read('record', { object: 'company', id: r.company_id })).followers).toEqual(['Watcher']);
  expect(await c.call('crm_reports', c.scout, {})).toEqual([]);
  const said = 'Hello. The budget is set in March.\nWe could start next year, the Budget allows it. We know C++.';
  await c.write([{ op: 'update', object: 'task', id, values: { transcript: said, asked: ['Who signs?'], findings: 'The director decides.' } }, { op: 'complete_task', id, outcome: 'reached', next_step: 'Send the price', next_date: '2027-01-08', text: 'Good talk' }]);
  expect((await c.call('crm_review_status', c.scout, { source_ref: 'qp:task:1' })).reports_waiting).toBe(1);
  for (const [k, why] of [[c.scout, 'assigned'], [c.sales, 'named'], [c.watch, 'following']]) {
    const got = await c.call('crm_reports', k, {});
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ why, kind: 'task', task_id: id, outcome: 'reached', next_step: 'Send the price', next_date: '2027-01-08', findings: 'The director decides.', source_ref: 'qp:task:1', by: 'Sam', has_transcript: true, asked: ['Who signs?'] });
    const lines = Object.fromEntries(got[0].matched.map((m: any) => [m.word, m.lines.length]));
    expect(lines).toEqual({ budget: 2, 'next year': 1, 'C++': 1 });
    expect(await c.call('crm_reports', k, { ids: [got[0].report_id] })).toEqual([]);
  }
  const told = (await c.read('record', { object: 'task', id })).told;
  expect(told.map((t: any) => [t.bot, t.why, !!t.collected_at])).toEqual([['Sales bot', 'named', true], ['Scout', 'assigned', true], ['Watcher', 'following', true]]);
  // the transcript is not copied into the timeline
  expect(JSON.stringify((await c.read('timeline', { object: 'task', id })).items)).not.toContain('March');
});

test('a result that is taken back is not sent, and a later change to it is sent again', async () => {
  const c = await bots(), r = await c.call('crm_plan_call', c.scout, { ...plan, report_to: [] }), id = r.call_id;
  const done = await c.write([{ op: 'complete_task', id, outcome: 'voicemail' }]);
  await c.undo(done.review_id);
  expect(await c.call('crm_reports', c.scout, {})).toEqual([]);
  await c.write([{ op: 'complete_task', id, outcome: 'no_answer' }]);
  const [first] = await c.call('crm_reports', c.scout, {});
  await c.call('crm_reports', c.scout, { ids: [first.report_id] });
  await c.write([{ op: 'update', object: 'task', id, values: { priority: 'low' } }]);
  expect(await c.call('crm_reports', c.scout, {})).toEqual([]);
  await c.write([{ op: 'update', object: 'task', id, values: { findings: 'Call back in May' } }]);
  expect((await c.call('crm_reports', c.scout, {}))[0].findings).toBe('Call back in May');
});

test('calls and emails written down on a followed record reach the follower, not the one who wrote them', async () => {
  const c = await bots(), person = await c.make('contact', { first_name: 'Rae' }), company = await c.make('company', { name: 'Cedar Union' });
  await c.write([{ op: 'link', a: { object: 'contact', id: person }, b: { object: 'company', id: company } }]);
  await c.write([{ op: 'follow', object: 'company', id: company, bot: 'watcher' }]);
  await c.write([{ op: 'log', kind: 'note', text: 'A note', on: [{ object: 'contact', id: person }] }]);
  const logged = await c.write([{ op: 'log', kind: 'call', text: 'Rang about the fee', outcome: 'reached', on: [{ object: 'contact', id: person }] }]);
  await c.bot(c.watch, 'submit', { ops: [{ op: 'log', kind: 'email', text: 'Sent by the watcher', on: [{ object: 'contact', id: person }] }] });
  const got = await c.call('crm_reports', c.watch, {});
  expect(got.map((x: any) => [x.kind, x.entry.kind, x.entry.text])).toEqual([['entry', 'call', 'Rang about the fee']]);
  await c.undo(logged.review_id);
  expect(await c.call('crm_reports', c.watch, {})).toEqual([]);
  await c.write([{ op: 'unfollow', object: 'company', id: company, bot: 'Watcher' }]);
  expect((await c.read('record', { object: 'company', id: company })).followers).toEqual([]);
});

test('follows move with a merge', async () => {
  const c = await bots(), a = await c.make('contact', { first_name: 'Rae' }), b = await c.make('contact', { first_name: 'Raye' });
  await c.write([{ op: 'follow', object: 'contact', id: b, bot: 'Scout' }]);
  await c.write([{ op: 'merge', object: 'contact', keep: a, lose: b }]);
  expect((await c.read('record', { object: 'contact', id: a })).followers).toEqual(['Scout']);
});

test('the numbers to call from are the owner\'s setting, and a call keeps the one it used', async () => {
  const c = await bots(), r = await c.call('crm_plan_call', c.scout, plan), id = r.call_id;
  expect((await c.read('schema')).call_numbers).toEqual([]);
  const numbers = [{ name: 'My iPhone', number: '+1 312 555 0150' }, { name: 'Sales line', number: '+1 312 555 0151' }];
  await c.manage('set', { key: 'call_numbers', value: numbers });
  expect((await c.read('schema')).call_numbers).toEqual(numbers);
  for (const value of ['312 555 0150', [{ name: 'No number' }], [{ name: '', number: '312 555 0150' }], [{ name: 'Words', number: 'call me' }], Array(11).fill(numbers[0])])
    await expect(c.manage('set', { key: 'call_numbers', value })).rejects.toThrow(/bad_value/);
  const used = 'Sales line, +1 312 555 0151';
  await c.write([{ op: 'update', object: 'task', id, values: { called_from: used } }, { op: 'complete_task', id, outcome: 'reached' }]);
  // a number swapped later does not change what the call says
  await c.manage('set', { key: 'call_numbers', value: [numbers[0]] });
  expect((await c.rec('task', id)).called_from).toBe(used);
});
