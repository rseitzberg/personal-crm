import { beforeEach, describe, expect, test } from 'vitest';
import { freshCrm } from './db';

let crm: Awaited<ReturnType<typeof freshCrm>>;
beforeEach(async () => { crm = await freshCrm(); }, 60_000);
const flow = async (w: object, start: object | false = {}) => {
  const id = (await crm.write([{ op: 'create_workflow', name: 'Flow', object: 'contact', trigger: { on: 'added' }, steps: [{ do: 'note', text: 'Hi {{first_name}}' }], ...w }])).results[0].id as string;
  if (start) await crm.write([{ op: 'start_workflow', id, ...start }]);
  return id;
};
const see = async (id: string) => (await crm.read('workflows', { id }))[0];
const notes = async (id: string, object = 'contact') => (await crm.read('timeline', { object, id, kinds: ['note'] })).items.map((i: any) => i.body);
const tasks = async () => (await crm.read('list', { object: 'task' })).rows;
const tick = () => crm.as('authenticated', crm.me, 'select crm_api.tick() r');
/** Moves the clock for everything that waits. */
const later = async (days: number) => { await crm.pg.exec(`update crm.workflow_runs set due_at = due_at - interval '${days} days'`); await tick(); };

describe('setting off', () => {
  test('added: runs once for a new record that passes the filter, and only while it is on', async () => {
    const early = await crm.make('contact', { first_name: 'Early', lifecycle_stage: 'lead' });
    const id = await flow({ trigger: { on: 'added', filter: { field: 'lifecycle_stage', value: 'lead' } }, steps: [{ do: 'task', title: 'Call {{first_name}} at {{company.name|home}}', task_type: 'call', due_in_days: 2, suggested_script: 'Ask about {{job_title|work}}' }] }, false);
    const before = await crm.make('contact', { first_name: 'Off', lifecycle_stage: 'lead' });
    await crm.write([{ op: 'start_workflow', id }]);
    const a = await crm.make('contact', { first_name: 'Ada', lifecycle_stage: 'lead' }); await crm.make('contact', { first_name: 'Bo' });
    expect(await tasks()).toMatchObject([{ title: 'Call Ada at home', contact_id: a, task_type: 'call', suggested_script: 'Ask about work', source_agent: 'Workflow: Flow' }]);
    expect(await see(id)).toMatchObject({ state: 'active', counts: { running: 0, done: 1, failed: 0 }, runs: [{ record: { title: 'Ada' }, state: 'done', log: [{ step: 'task', result: 'Done' }] }] });
    await crm.write([{ op: 'pause_workflow', id }]); await crm.make('contact', { first_name: 'Cy', lifecycle_stage: 'lead' }); expect(await tasks()).toHaveLength(1);
    expect([early, before]).toHaveLength(2);
    // what a step did is an ordinary change, with its own undo
    await crm.undo((await see(id)).runs[0].log[0].change_id); expect(await tasks()).toHaveLength(0);
  });

  test('changed: a deal reaching a stage works on the people behind it', async () => {
    const won = (await crm.read('schema')).pipelines[0].stages.find((s: any) => s.kind === 'won').id;
    const [c, o, d] = [await crm.make('contact', { first_name: 'Ada' }), await crm.make('company', { name: 'Lane Ltd' }), await crm.make('deal', { name: 'Roof', amount: 1200 })];
    await crm.write([{ op: 'link', a: { object: 'deal', id: d }, b: { object: 'contact', id: c } }, { op: 'link', a: { object: 'deal', id: d }, b: { object: 'company', id: o } }]);
    await flow({ object: 'deal', trigger: { on: 'changed', field: 'stage_id', filter: { field: 'stage_id', value: won } }, steps: [{ do: 'update', on: 'contact', values: { lifecycle_stage: 'customer' } }, { do: 'task', title: 'Thank {{contact.first_name}} for {{name}} ({{amount}}, {{stage_id}})' }] });
    await crm.write([{ op: 'update', object: 'deal', id: d, values: { stage_id: 'Contacted' } }]); expect(await tasks()).toHaveLength(0);
    await crm.write([{ op: 'update', object: 'deal', id: d, values: { stage_id: won } }]);
    expect((await crm.rec('contact', c)).lifecycle_stage).toBe('customer');
    expect(await tasks()).toMatchObject([{ title: 'Thank Ada for Roof (1,200, Won)', contact_id: c, company_id: o, deal_id: d }]);
  });

  test('matches: only those who start to match, by a change, a segment, or time passing', async () => {
    const old = await crm.make('contact', { first_name: 'Old', job_title: 'VIP' }), ada = await crm.make('contact', { first_name: 'Ada' }), bo = await crm.make('contact', { first_name: 'Bo' });
    const seg = (await crm.write([{ op: 'create_segment', name: 'Top', kind: 'static', records: [] }])).results[0].id;
    await flow({ again: true, trigger: { on: 'matches', filter: { or: [{ field: 'job_title', value: 'VIP' }, { segment: seg }] } } });
    await tick(); expect(await notes(old)).toEqual([]);
    await crm.write([{ op: 'update', object: 'contact', id: ada, values: { job_title: 'VIP' } }]); await crm.write([{ op: 'segment_add', id: seg, records: [bo] }]);
    expect([await notes(ada), await notes(bo)]).toEqual([['Hi Ada'], ['Hi Bo']]);
    await crm.write([{ op: 'update', object: 'contact', id: ada, values: { phone: '312 555 0101' } }]); expect(await notes(ada)).toHaveLength(1); // still matches: nothing new
    await crm.write([{ op: 'update', object: 'contact', id: ada, values: { job_title: 'Other' } }]); await crm.write([{ op: 'update', object: 'contact', id: ada, values: { job_title: 'VIP' } }]); expect(await notes(ada)).toHaveLength(2);
    await expect(crm.write([{ op: 'archive_segment', id: seg }])).rejects.toThrow('in_use');

    const quiet = await flow({ name: 'Quiet', trigger: { on: 'matches', filter: { field: 'updated_at', op: 'older_than_days', value: 5 } }, steps: [{ do: 'task', title: 'Check in with {{first_name}}' }] });
    await crm.pg.exec(`alter table crm.contacts disable trigger all; update crm.contacts set updated_at = now() - interval '9 days' where first_name = 'Old'; alter table crm.contacts enable trigger all`);
    await tick(); await tick(); expect((await tasks()).map((t: any) => t.title)).toEqual(['Check in with Old']); expect((await see(quiet)).counts.done).toBe(1);
  });

  test('starting it for everyone who matches now', async () => {
    for (const n of ['Ada', 'Bo', 'Cy']) await crm.make('contact', { first_name: n });
    expect((await crm.read('workflow_estimate', { object: 'contact', trigger: { on: 'added', filter: { field: 'first_name', op: 'neq', value: 'Cy' } } })).total).toBe(2);
    const id = await flow({ trigger: { on: 'added', filter: { field: 'first_name', op: 'neq', value: 'Cy' } } }, { existing: true });
    expect((await see(id)).counts.done).toBe(2);
  });
});

describe('steps', () => {
  test('wait, branch, and pause in between', async () => {
    const id = await flow({ steps: [{ do: 'wait', days: 3 }, { do: 'if', filter: { field: 'phone', op: 'not_empty' }, then: [{ do: 'note', text: 'Call' }], else: [{ do: 'note', text: 'Find a number' }] }, { do: 'note', text: 'End' }] });
    const a = await crm.make('contact', { first_name: 'Ada', phone: '312 555 0101' }), b = await crm.make('contact', { first_name: 'Bo' });
    await tick(); expect(await notes(a)).toEqual([]); expect((await see(id)).runs[0]).toMatchObject({ state: 'running', log: [{ result: expect.stringContaining('Waits until') }] });
    await crm.write([{ op: 'pause_workflow', id }, { op: 'update_workflow', id, steps: [{ do: 'note', text: 'New' }] }]); await later(4); expect(await notes(a)).toEqual([]);
    await crm.write([{ op: 'start_workflow', id }]); await tick();
    expect([await notes(a), await notes(b)].map((x) => x.sort())).toEqual([['Call', 'End'], ['End', 'Find a number']]); // finishes with the steps it began with
  });

  test('a merged person goes on, an archived one stops, a broken step fails alone', async () => {
    const seg = (await crm.write([{ op: 'create_segment', name: 'Gone', kind: 'static', records: [] }])).results[0].id;
    const id = await flow({ steps: [{ do: 'wait', days: 1 }, { do: 'note', text: 'Later' }, { do: 'add_to_segment', segment: seg }] });
    const [a, b, c] = [await crm.make('contact', { first_name: 'Ada' }), await crm.make('contact', { first_name: 'Bo' }), await crm.make('contact', { first_name: 'Cy' })];
    await crm.write([{ op: 'merge', object: 'contact', keep: c, lose: a }]); await crm.write([{ op: 'archive', object: 'contact', id: b }]);
    await crm.pg.exec(`update crm.segments set archived_at = now()`); await later(2);
    expect(await notes(c)).toEqual(['Later', 'Later']); expect((await see(id)).runs.map((r: any) => r.state)).toEqual(['failed', 'stopped', 'failed']);
    expect((await see(id)).runs[0].log.at(-1).result).toBe('Failed: no segment "' + seg + '"');
  });

  test('what cannot work is refused when it is saved', async () => {
    const bad: [object, string][] = [[{ steps: [] }, 'bad_steps'], [{ steps: [{ do: 'dance' }] }, 'unknown step'], [{ steps: [{ do: 'note', text: 'Hi {{nope}}' }] }, 'no field "nope"'], [{ steps: [{ do: 'note', text: 'Hi {{First Name}}' }] }, 'write a field as'],
      [{ steps: [{ do: 'wait' }] }, 'one minute'], [{ steps: [{ do: 'update', values: { nope: 1 } }] }, 'unknown_field'], [{ steps: [{ do: 'update', on: 'task', values: { title: 'x' } }] }, 'no linked'], [{ steps: [{ do: 'if', filter: {}, then: [] }] }, 'at least one rule'],
      [{ trigger: { on: 'full moon' } }, 'bad_trigger'], [{ trigger: { on: 'matches' } }, 'what it must match'], [{ trigger: { on: 'changed', field: 'nope' } }, 'unknown_field'], [{ steps: [{ do: 'hand_off', to: 'Nobody', message: 'x' }] }, 'no bot called']];
    for (const [w, why] of bad) await expect(flow(w)).rejects.toThrow(why);
    const id = await flow({}); await expect(crm.write([{ op: 'update_workflow', id, steps: [{ do: 'note', text: 'x' }] }])).rejects.toThrow('locked: pause');
    await expect(flow({ name: 'FLOW' })).rejects.toThrow('already a workflow with that name');
  });
});

describe('keeping it in hand', () => {
  test('two workflows that set each other off are stopped, and the save itself still works', async () => {
    const say = (from: string, to: string) => ({ name: from, again: true, trigger: { on: 'changed', field: 'job_title', filter: { field: 'job_title', value: from } }, steps: [{ do: 'update', values: { job_title: to } }] });
    await flow(say('Ping', 'Pong')); await flow(say('Pong', 'Ping'));
    const a = await crm.make('contact', { first_name: 'Ada', job_title: 'Ping' }); expect((await crm.rec('contact', a)).first_name).toBe('Ada');
    expect((await crm.read('news')).workflows).toMatchObject([{ why: expect.stringContaining('setting each other off') }]);
  });

  test('a flood pauses it without starting anything for the flood', async () => {
    const id = await flow({});
    await crm.write([{ op: 'import', columns: ['First name', 'Email'], rows: Array.from({ length: 120 }, (_, i) => [`F${i}`, `f${i}@x.example`]) }]);
    expect(await see(id)).toMatchObject({ state: 'paused', why: expect.stringContaining('120 records'), counts: { done: 0, running: 0 } });
    expect((await crm.read('list', { object: 'contact' })).total).toBe(120);
  });

  test('a field it needs disappears: it pauses, saving goes on', async () => {
    await crm.write([{ op: 'create_field', object: 'contact', label: 'Club' }]);
    const id = await flow({ trigger: { on: 'added', filter: { field: 'club', op: 'not_empty' } } }); await crm.write([{ op: 'archive_field', object: 'contact', key: 'club' }]);
    await crm.make('contact', { first_name: 'Ada' }); expect(await see(id)).toMatchObject({ state: 'paused', why: expect.stringContaining('no longer works') });
  });

  test('checking first saves and starts nothing; undo takes back a start and a new workflow', async () => {
    const id = await flow({}); await crm.write([{ op: 'create', object: 'contact', values: { first_name: 'Ada' } }], { dry_run: true }); expect((await see(id)).runs).toEqual([]);
    const made = await crm.write([{ op: 'create_workflow', name: 'Two', trigger: { on: 'added' }, steps: [{ do: 'note', text: 'x' }] }]), on = await crm.write([{ op: 'start_workflow', id: 'Two' }]);
    await crm.undo(on.review_id); expect((await see(made.results[0].id)).state).toBe('draft');
    await expect(crm.undo(made.review_id)).rejects.toThrow('changed_since'); await crm.write([{ op: 'archive_workflow', id: 'Two' }]); expect(await crm.read('workflows')).toHaveLength(1);
  });
});

test('bots draft a workflow, only the owner starts it, and a handoff reaches the right bot', async () => {
  const key = (await crm.manage('add_bot', { name: 'Scout' })).key, other = (await crm.manage('add_bot', { name: 'Other' })).key;
  const made = await crm.bot(key, 'submit', { reason: 'x', ops: [{ op: 'create_workflow', name: 'Research', trigger: { on: 'added' }, steps: [{ do: 'hand_off', to: 'scout', message: 'Find a phone number for {{name}}' }] }] });
  expect(made.status).toBe('approved'); const id = made.results[0].id;
  const ask = await crm.bot(key, 'submit', { reason: 'x', ops: [{ op: 'start_workflow', id }] }); expect(ask).toMatchObject({ status: 'pending', waits_for: ['automation'] });
  // it cannot be changed under the owner's nose, but one change may do both
  const twist = { op: 'update_workflow', id, steps: [{ do: 'note', text: 'Something else' }] };
  await expect(crm.bot(key, 'submit', { reason: 'x', ops: [twist] })).rejects.toThrow('locked');
  const [both] = (await crm.bot(key, 'submit', { reason: 'x', ops: [{ op: 'create_workflow', name: 'Two steps', trigger: { on: 'added' }, steps: [{ do: 'note', text: 'a' }] }] })).results;
  const one = await crm.bot(key, 'submit', { reason: 'x', ops: [{ ...twist, id: both.id }, { op: 'start_workflow', id: both.id }] }); expect((await crm.decide(one.review_id, true)).status).toBe('approved');
  await crm.write([{ op: 'pause_workflow', id: both.id }]);
  const c = await crm.make('contact', { first_name: 'Ada', last_name: 'Lane' }); expect(await crm.bot(key, 'handoffs')).toEqual([]);
  await crm.decide(ask.review_id, true); const d = await crm.make('contact', { first_name: 'Bo' });
  expect((await crm.bot(key, 'dashboard')).handoffs_waiting).toBe(1); expect((await crm.bot(other, 'dashboard')).handoffs_waiting).toBeUndefined();
  const [h] = await crm.bot(key, 'handoffs'); expect(h).toMatchObject({ workflow: 'Research', message: 'Find a phone number for Bo', record: { object: 'contact', id: d } });
  await expect(crm.bot(other, 'handoffs', { id: h.id })).rejects.toThrow('not_found');
  expect(await crm.bot(key, 'handoffs', { id: h.id, reply: 'Found it' })).toEqual([]); expect((await see(id)).runs[0].log.at(-1).result).toBe('Scout finished: Found it');
  await expect(crm.as('anon', {}, 'select crm_api.tick() r')).rejects.toThrow(); expect(c).toBeTruthy();
});

test('the owner chooses what things are called', async () => {
  await crm.manage('set', { key: 'names', value: { deal: { one: 'Project', many: 'Projects' } } }); expect((await crm.read('schema')).names.deal.many).toBe('Projects');
  for (const value of [{ deal: { one: 'x' } }, { cat: { one: 'a', many: 'b' } }, []]) await expect(crm.manage('set', { key: 'names', value })).rejects.toThrow('bad_value');
});
