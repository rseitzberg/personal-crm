import { beforeEach, expect, test } from 'vitest';
import { handle } from '../supabase/functions/crm/handler';
import { TOOLS } from '../supabase/functions/crm/tools';
import { freshCrm } from './db';

let crm: Awaited<ReturnType<typeof freshCrm>>, key: string;
const db = async (k: string, a: string, args: object) => { try { return { data: await crm.bot(k, a, args) }; } catch (e) { return { error: (e as Error).message }; } };
const http = async (path: string, body?: unknown, k = key) => {
  const r = await handle(new Request(`https://x.example/functions/v1/crm${path}`, { method: body === undefined ? 'GET' : 'POST', headers: k ? { authorization: `Bearer ${k}` } : {}, body: body === undefined ? undefined : JSON.stringify(body) }), db);
  return { status: r.status, body: r.status === 202 ? null : await r.json() };
};
const call = async (name: string, args: object = {}) => {
  const { body } = await http('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  const text = body.result.content[0].text;
  return { error: body.result.isError as boolean, value: body.result.isError ? text : JSON.parse(text) };
};
beforeEach(async () => { crm = await freshCrm(); key = (await crm.manage('add_bot', { name: 'Scout' })).key; }, 60_000);

test('no key or a wrong key gets nothing', async () => {
  expect((await http('/v1/dashboard', {}, '')).status).toBe(401);
  expect((await http('/v1/dashboard', {}, 'crm_wrong')).status).toBe(401);
  expect((await http('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize' }, 'crm_wrong')).status).toBe(401);
  expect((await http('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'crm_dashboard' } }, 'crm_wrong')).status).toBe(401);
});

test('MCP handshake and tools', async () => {
  const init = await http('/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  expect(init.body.result).toMatchObject({ protocolVersion: '2025-03-26', serverInfo: { name: 'crm' } });
  expect((await http('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
  const names = (await http('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' })).body.result.tools.map((t: any) => t.name);
  expect(names).toHaveLength(TOOLS.length);
  expect(names.filter((n: string) => /approve|apply|undo|decide/.test(n))).toEqual([]);
  for (const t of ['crm_schema', 'crm_dashboard', 'crm_board', 'crm_duplicates', 'crm_events']) expect((await call(t)).error).toBe(false);
});

test('a planned call finds the company, adds the person, and is not made twice', async () => {
  const co = await crm.make('company', { name: 'Harbor', domain: 'harbor.example', phone: '312 555 0100' });
  const args = { source_ref: 'qp:task:9', company: { name: 'Harbor Inc', website: 'https://harbor.example' }, person: { name: 'Mary Ann Lee', role: 'Manager', email: 'Mary@harbor.example' }, reason: 'Contract ends', script: 'Say hello', due: '2026-12-28T10:00:00-06:00', asked_by: 'HVAC Career' };
  const { value } = await call('crm_plan_call', args);
  expect(value).toMatchObject({ status: 'approved', company_id: co, created: { company: false, person: true } });
  expect(await crm.rec('company', co)).toMatchObject({ name: 'Harbor' });
  expect(await crm.rec('contact', value.person_id)).toMatchObject({ first_name: 'Mary Ann', last_name: 'Lee', links_: { company: { id: co } } });
  expect(await crm.rec('task', value.call_id)).toMatchObject({ title: 'Call Mary Ann Lee', task_type: 'call', reasoning: 'Contract ends', suggested_script: 'Say hello', source_agent: 'Scout' });
  expect((await call('crm_plan_call', args)).value.call_id).toBe(value.call_id);
  expect((await crm.read('list', { object: 'task' })).total).toBe(1);
  await crm.write([{ op: 'complete_task', id: value.call_id, outcome: 'voicemail', next_step: 'Try Tuesday' }]);
  expect((await call('crm_last_interactions', { person_id: value.person_id })).value).toMatchObject([{ call_id: value.call_id, outcome: 'voicemail', next_step: 'Try Tuesday' }]);
  // a call to a company with no person, and neither
  expect((await call('crm_plan_call', { source_ref: 'b', company: { name: 'Solo' }, reason: 'x' })).value.person_id).toBeUndefined();
  expect(await call('crm_plan_call', { source_ref: 'c', reason: 'x' })).toMatchObject({ error: true, value: expect.stringContaining('company or a person') });
});

test('plain JSON: the briefing, a report, a change, and clear errors', async () => {
  expect((await http('/v1/dashboard/summary')).body.counts).toEqual({ contacts: 0, companies: 0 });
  expect((await http('/v1/reports/query', { metric: 'conversion' })).body.metric).toBe('conversion');
  const r = await http('/v1/submit', { reason: 'x', ops: [{ op: 'create', object: 'contact', values: { first_name: 'A' } }] });
  expect(r.body.status).toBe('approved');
  expect(await http('/v1/submit', { ops: [{ op: 'create', object: 'contact', values: { nope: 1 } }] })).toMatchObject({ status: 400, body: { error: expect.stringContaining('unknown_field') } });
  expect((await http('/v1/manage', { action: 'add_bot' })).status).toBe(404);
  expect((await http('/v1/record?object=contact&id=00000000-0000-4000-8000-000000000009')).status).toBe(404);
  expect(await call('crm_add_note', { person_id: r.body.results[0].id })).toMatchObject({ error: true, value: 'bad_value: missing text' });
  expect((await call('crm_add_note', { person_id: r.body.results[0].id, text: 'Hi' })).value.status).toBe('approved');
});

test('a bot imports CSV, objects or lists, checks first, and builds segments', async () => {
  const csv = 'Name;Email;Company\n"Lane; Ada";ada@x.example;"Lane ""Best"" Ltd"\nBo Finn;bo@x.example;\n';
  expect((await call('crm_import', { reason: 'x', csv, dry_run: true })).value).toMatchObject({ status: 'preview', results: [{ contacts_created: 2, companies_created: 1 }] });
  expect((await http('/v1/list', { object: 'contact' })).body.total).toBe(0);
  const done = (await call('crm_import', { reason: 'x', csv, segment: 'Fair', source_ref: 'f:1' })).value; expect(done).toMatchObject({ status: 'approved', results: [{ contacts_created: 2 }] });
  expect((await call('crm_import', { reason: 'x', csv, segment: 'Fair', source_ref: 'f:1' })).value.review_id).toBe(done.review_id);
  expect((await call('crm_list', { object: 'company' })).value.rows[0].name).toBe('Lane "Best" Ltd');
  expect((await http('/v1/import', { reason: 'x', rows: [{ who: 'Cy Moss', mail: 'cy@x.example' }], map: { who: 'contact.full_name', mail: 'contact.email' } })).body).toMatchObject({ status: 'approved', results: [{ contacts_created: 1 }] });
  expect((await http('/v1/import', { reason: 'x', columns: ['Email', 'Title'], rows: [['cy@x.example', 'Owner']] })).body.results[0].records_updated).toBe(1);
  expect((await call('crm_segments')).value).toMatchObject([{ name: 'Fair', member_count: 2 }]);
  expect((await call('crm_segment_preview', { object: 'contact', filter: { and: [{ segment: 'fair' }, { field: 'first_name', value: 'Bo' }] } })).value.total).toBe(1);
  expect((await call('crm_import', { reason: 'x', csv: 'Shoe\n9\n' })).error).toBe(true);
});

test('a bot reads what was sent back, and is told when it is stopped', async () => {
  const add = { reason: 'x', ops: [{ op: 'create', object: 'company', values: { name: 'Lane' } }] }, a = (await call('crm_submit', add)).value;
  await crm.manage('send_back', { id: a.review_id, text: 'It is Lane Ltd' });
  expect((await call('crm_schema')).value.suggestions_waiting).toBe(1); expect((await call('crm_feedback')).value).toMatchObject([{ suggestion: 'It is Lane Ltd' }]);
  await call('crm_submit', { reason: 'As you said', answers: a.review_id, ops: [{ op: 'update', object: 'company', id: a.results[0].id, values: { name: 'Lane Ltd' } }] });
  expect((await call('crm_feedback')).value).toEqual([]);
  await call('crm_submit', add); expect((await call('crm_submit', add)).value).toMatchObject({ status: 'pending', waits_for: ['loop'] });
  expect((await http('/v1/submit', add)).status).toBe(403); expect((await call('crm_submit', add)).value).toMatch(/^paused:/);
});
