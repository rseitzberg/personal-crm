// Checks what only a real Supabase can show: who gets in, the second step, the bot address, and signing in on screen.
// Needs `npm run db:local`. Leaves its made-up test data behind; `npx supabase stop --no-backup` clears it.
import { chromium } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { limitBrowser } from '../tests/limited-browser.mjs';

const env = JSON.parse(execFileSync('npx', ['supabase', 'status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).match(/\{[\s\S]*\}/)[0]);
const { API_URL: url, ANON_KEY: anon, SERVICE_ROLE_KEY: service, DB_URL } = env;
assert.match(url, /^http:\/\/(127\.0\.0\.1|localhost):/, 'only against a local Supabase');

const http = async (path, { token = anon, key = anon, body, headers = {}, method = body === undefined ? 'GET' : 'POST' } = {}) => {
  const r = await fetch(url + path, { method, headers: { apikey: key, authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const rpc = (fn, args, token) => http(`/rest/v1/rpc/${fn}`, { token, body: args, headers: { 'content-profile': 'crm_api' } });
const totp = (secret, at = Date.now()) => {
  const bits = [...secret.replace(/=+$/, '')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const t = Buffer.alloc(8); t.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))).update(t).digest(), o = h.at(-1) & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
};
const tag = randomBytes(4).toString('hex'), password = randomBytes(12).toString('hex');
const user = async (name) => {
  const email = `${name}-${tag}@test.example`, r = await http('/auth/v1/admin/users', { key: service, token: service, body: { email, password, email_confirm: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { email, id: r.body.id };
};
const signIn = async (email) => (await http('/auth/v1/token?grant_type=password', { body: { email, password } })).body.access_token;
const own = ({ id }) => execFileSync('psql', [DB_URL, '-qv', 'ON_ERROR_STOP=1', '-c', `set role crm_migrator; insert into crm.owners (user_id, name) values ('${id}', 'Test owner')`]);
let n = 0; const step = async (name, f) => { await f(); n++; console.log('ok  ', name); };
const refused = (r, what) => assert.ok(r.status >= 400, `${what} was let in: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
const CALLS = [['read', { action: 'dashboard', args: {} }], ['write', { ops: [], meta: {} }], ['manage', { action: 'add_bot', args: { name: 'x' } }], ['undo', { id: '00000000-0000-4000-8000-000000000001' }], ['decide', { id: '00000000-0000-4000-8000-000000000001', approve: true, note: null, ops: null }]];

const [owner, stranger, screen] = await Promise.all(['owner', 'stranger', 'screen'].map(user));
own(owner); own(screen);

await step('signed out: every call and every table is refused', async () => {
  for (const [fn, args] of CALLS) refused(await rpc(fn, args), fn);
  for (const schema of ['crm', 'crm_api', 'public']) refused(await http('/rest/v1/contacts?select=*', { headers: { 'accept-profile': schema } }), `${schema}.contacts`);
  refused(await http('/auth/v1/signup', { body: { email: `new-${tag}@test.example`, password } }), 'sign-up');
});
await step('someone else with an account is refused', async () => {
  const t = await signIn(stranger.email);
  assert.ok(t); assert.equal((await rpc('whoami', {}, t)).body.owner, false);
  for (const [fn, args] of CALLS) refused(await rpc(fn, args, t), fn);
});
let token;
await step('the owner needs the second step, then gets in', async () => {
  const first = await signIn(owner.email);
  assert.deepEqual((({ owner: o, needs_second_step: s }) => [o, s])((await rpc('whoami', {}, first)).body), [false, true]);
  for (const [fn, args] of CALLS) refused(await rpc(fn, args, first), fn);
  const f = (await http('/auth/v1/factors', { token: first, body: { factor_type: 'totp', friendly_name: 'test' } })).body;
  const c = (await http(`/auth/v1/factors/${f.id}/challenge`, { token: first, body: {} })).body;
  token = (await http(`/auth/v1/factors/${f.id}/verify`, { token: first, body: { challenge_id: c.id, code: totp(f.totp.secret) } })).body.access_token;
  assert.equal((await rpc('whoami', {}, token)).body.owner, true);
  assert.equal((await rpc('read', { action: 'dashboard', args: {} }, token)).status, 200);
});
await step('a bot saves, asks, and cannot decide; the owner approves and undoes', async () => {
  const bot = (await rpc('manage', { action: 'add_bot', args: { name: `Scout ${tag}` } }, token)).body, fn = '/functions/v1/crm';
  const as = (key) => ({ headers: { authorization: `Bearer ${key}` } });
  const tool = async (name, args) => { const r = await http(`${fn}/mcp`, { ...as(bot.key), body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } }); assert.equal(r.status, 200, JSON.stringify(r)); assert.ok(!r.body.result.isError, r.body.result.content?.[0].text); return JSON.parse(r.body.result.content[0].text); };
  // the list of tools is fixed text without data, so only calls and the handshake check the key
  for (const m of [{ method: 'initialize' }, { method: 'tools/call', params: { name: 'crm_dashboard', arguments: {} } }]) refused(await http(`${fn}/mcp`, { ...as('crm_wrong'), body: { jsonrpc: '2.0', id: 1, ...m } }), 'a wrong key');
  const plan = await tool('crm_plan_call', { source_ref: `t:${tag}`, person: { name: `Ada Test${tag}`, phone: '312 555 0101' }, reason: 'A check' });
  assert.equal(plan.status, 'approved');
  const del = await tool('crm_submit', { reason: 'Not needed', ops: [{ op: 'archive', object: 'contact', id: plan.person_id }] });
  assert.equal(del.status, 'pending');
  for (const [f, args] of CALLS) refused(await rpc(f, args, bot.key), `${f} with a bot's key`);
  const gone = async () => (await rpc('read', { action: 'record', args: { object: 'contact', id: plan.person_id } }, token)).body.record.archived_at;
  assert.ok(!(await gone()));
  assert.equal((await rpc('decide', { id: del.review_id, approve: true, note: null, ops: null }, token)).status, 200); assert.ok(await gone());
  assert.equal((await rpc('undo', { id: del.review_id }, token)).status, 200); assert.ok(!(await gone()));
  // a change sent three times stops the bot, and what the owner sends back reaches it
  await rpc('manage', { action: 'send_back', args: { id: plan.review_id, text: 'Wrong number' } }, token); assert.equal((await tool('crm_feedback', {}))[0].suggestion, 'Wrong number');
  const again = { reason: 'x', ops: [{ op: 'log', text: 'Left a message', on: [{ object: 'contact', id: plan.person_id }] }] };
  for (const s of ['approved', 'approved', 'pending']) assert.equal((await tool('crm_submit', again)).status, s);
  assert.equal((await http(`${fn}/v1/submit`, { ...as(bot.key), body: again })).status, 403);
  await rpc('manage', { action: 'revoke_bot', args: { id: bot.id } }, token);
  refused(await http(`${fn}/v1/dashboard`, as(bot.key)), 'a bot that was turned off');
});
await step('the workflow example in docs/API.md: a bot asks, the owner starts it, a new lead sets it off', async () => {
  const name = `Scout W${tag}`, bot = (await rpc('manage', { action: 'add_bot', args: { name } }, token)).body, key = { headers: { authorization: `Bearer ${bot.key}` } };
  const example = readFileSync(new URL('../docs/API.md', import.meta.url), 'utf8').match(/```json\n(\{[^`]*create_workflow[^`]*)```/)[1].replace('"Scout"', JSON.stringify(name)).replace('Welcome a new lead', `Welcome ${tag}`);
  const asked = (await http('/functions/v1/crm/v1/submit', { ...key, body: JSON.parse(example) })).body;
  assert.equal(asked.status, 'pending', JSON.stringify(asked));
  assert.equal((await rpc('decide', { id: asked.review_id, approve: true, note: null, ops: null }, token)).body.status, 'approved');
  const lead = await http('/functions/v1/crm/v1/submit', { ...key, body: { reason: 'x', ops: [{ op: 'create', object: 'contact', values: { first_name: `Wen${tag}`, lifecycle_stage: 'lead' } }] } });
  assert.equal(lead.body.status, 'approved', JSON.stringify(lead.body));
  assert.ok(JSON.stringify((await rpc('read', { action: 'list', args: { object: 'task', limit: 50 } }, token)).body).includes(`Call Wen${tag}`));
  assert.equal((await rpc('tick', {}, token)).status, 200); refused(await rpc('tick', {}), 'tick, signed out'); refused(await rpc('tick', {}, bot.key), "tick with a bot's key");
});
await step('2000 rows from a bot wait, are approved, and can be undone, without running out of time', async () => {
  const bot = (await rpc('manage', { action: 'add_bot', args: { name: `Importer ${tag}` } }, token)).body, timed = async (what, f) => { const t = Date.now(), r = await f(); console.log(`     ${what}: ${((Date.now() - t) / 1000).toFixed(1)}s`); assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300)); return r.body; };
  const csv = ['First name,Last name,Email,Phone,Company', ...Array.from({ length: 2000 }, (_, i) => `P${i},Q${i},p${i}-${tag}@test.example,${3125200000 + i},Firm ${i % 200} ${tag}`)].join('\n');
  // the planner now believes the tables are tiny, as it does right before a real first import
  execFileSync('psql', [DB_URL, '-qv', 'ON_ERROR_STOP=1', '-c', 'set role crm_migrator; analyze crm.contacts, crm.companies, crm.links, crm.change_rows']);
  const asked = await timed('send', () => http('/functions/v1/crm/v1/import', { headers: { authorization: `Bearer ${bot.key}` }, body: { reason: 'A check', csv } }));
  assert.equal(asked.status, 'pending'); assert.equal(asked.results[0].contacts_created, 2000);
  assert.equal((await timed('approve', () => rpc('decide', { id: asked.review_id, approve: true, note: null, ops: null }, token))).status, 'approved');
  await timed('open the list', () => rpc('read', { action: 'list', args: { object: 'contact', limit: 50 } }, token)); await timed('home', () => rpc('read', { action: 'dashboard', args: {} }, token));
  const [, , mail] = (await rpc('write', { ops: [{ op: 'create_segment', ref: 's', name: `Everyone ${tag}`, filter: { field: 'email', op: 'contains', value: `-${tag}@` } }, { op: 'create_template', name: `Hi ${tag}`, subject: 'Hi {{first_name}}', body: 'From {{company.name}}' }, { op: 'create_email', template: `Hi ${tag}`, segments: ['$s'] }], meta: {} }, token)).body.results;
  assert.equal((await timed('preview an email to all', () => rpc('read', { action: 'email_preview', args: { id: mail.id } }, token))).total, 2000);
  assert.equal((await timed('approve it', () => rpc('write', { ops: [{ op: 'approve_email', id: mail.id }], meta: {} }, token))).results[0].people, 2000);
  await timed('undo the import', () => rpc('undo', { id: asked.review_id }, token));
  await rpc('manage', { action: 'revoke_bot', args: { id: bot.id } }, token);
});
await step('a booking page: closed to all, then open to visitors, who see only free times', async () => {
  const slug = `call-${tag}`, book = (action, args) => rpc('book', { slug, action, args }), page = { op: 'create_booking_page', ref: 'p', name: 'Call', slug, notice_hours: 0, place: 'secret-place', hours: [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: '09:00', to: '17:00' })) };
  await rpc('write', { ops: [page], meta: {} }, token); refused(await book('page', {}), 'a closed page'); assert.equal((await rpc('write', { ops: [{ op: 'open_booking_page', id: slug }], meta: {} }, token)).status, 200);
  const p = await book('page', {}); assert.equal(p.status, 200); assert.deepEqual(Object.keys(p.body).sort(), ['intro', 'last_day', 'minutes', 'name', 'times', 'today']); const at = p.body.times.at(-1), args = { name: 'Vi Sitor', email: `vi-${tag}@x.example`, at };
  const both = await Promise.all([book('book', args), book('book', { ...args, email: `wo-${tag}@x.example` })]); assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]); // two at once: only one gets the time
  await rpc('write', { ops: [{ op: 'archive_booking_page', id: slug }], meta: {} }, token); refused(await book('page', {}), 'an archived page');
});
await step('signing in on screen: password, scan, code, sign out, code again', async () => {
  const e = { ...process.env, VITE_SUPABASE_URL: url, VITE_SUPABASE_KEY: anon }, dir = '../node_modules/.stack-build';
  execFileSync('npx', ['vite', 'build', 'web', '--outDir', dir, '--emptyOutDir'], { env: e, stdio: 'ignore' });
  const server = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', 'web', '--outDir', dir, '--port', '4180', '--strictPort'], { stdio: 'ignore' });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    for (let i = 0; i < 50 && !(await fetch('http://localhost:4180').catch(() => null)); i++) await new Promise((r) => setTimeout(r, 200));
    const page = await browser.newPage(); page.setDefaultTimeout(15_000); await page.addInitScript(limitBrowser); await page.goto('http://localhost:4180');
    const login = async () => { await page.getByLabel('Email').fill(screen.email); await page.getByLabel('Password').fill(password); await page.getByRole('button', { name: 'Sign in' }).click(); };
    const code = async (at) => { await page.getByLabel('Code from your authenticator app').fill(totp(secret, at)); await page.getByRole('button', { name: 'Continue' }).click(); await page.getByRole('navigation', { name: 'Main' }).waitFor(); };
    await login(); const secret = await page.locator('code').textContent(); await page.locator('img').waitFor(); await code();
    await page.goto('http://localhost:4180/#/settings/general'); await page.getByRole('button', { name: 'Sign out' }).click();
    await login(); await page.getByLabel('Code from your authenticator app').waitFor(); assert.equal(await page.locator('img').count(), 0);
    await code(Date.now() + 30_000); // the next code: one already used is refused
  } finally { await browser.close(); server.kill(); }
});
console.log(`${n} checks passed`);
