// Checks what only a real Supabase can show: who gets in, the second step, the bot address, and signing in on screen.
// SHOTS=<folder> keeps two pictures. Needs `npm run db:local`. Leaves its made-up test data behind; `npx supabase stop --no-backup` clears it.
import { chromium } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { limitBrowser } from '../tests/limited-browser.mjs';
import { softwareKey } from './software-key.mjs';

const env = JSON.parse(execFileSync('npx', ['supabase', 'status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).match(/\{[\s\S]*\}/)[0]);
const { API_URL: url, ANON_KEY: anon, SERVICE_ROLE_KEY: service, DB_URL } = env;
assert.match(url, /^http:\/\/(127\.0\.0\.1|localhost):/, 'only against a local Supabase');

const http = async (path, { token = anon, key = anon, body, headers = {}, method = body === undefined ? 'GET' : 'POST' } = {}) => {
  const r = await fetch(url + path, { method, headers: { apikey: key, authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const rpc = (fn, args, token) => http(`/rest/v1/rpc/${fn}`, { token, body: args, headers: { 'content-profile': 'crm_api' } });
const tag = randomBytes(4).toString('hex'), password = randomBytes(12).toString('hex');
const user = async (name) => {
  const email = `${name}-${tag}@test.example`, r = await http('/auth/v1/admin/users', { key: service, token: service, body: { email, password, email_confirm: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { email, id: r.body.id };
};
const signIn = async (email) => (await http('/auth/v1/token?grant_type=password', { body: { email, password } })).body.access_token;
const own = ({ id }) => execFileSync('psql', [DB_URL, '-qv', 'ON_ERROR_STOP=1', '-c', `set role crm_migrator; insert into crm.owners (user_id, name) values ('${id}', 'Test owner'); delete from crm.keys; update crm.settings set value = '{}' where key = 'key_site'`]);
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
const site = { domain: 'localhost', address: 'http://localhost:4180' }, keys = async (action, args, t) => { const r = await rpc('keys', { action, args }, t); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const keyCall = (route, body, t) => http(`/functions/v1/crm-key/${route}`, { token: t, body });
const ask = async (kind, t) => { const r = await keyCall('options', { kind }, t); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const show = async (key, t, lie) => { const o = await ask('use', t); return keyCall('check', { kind: 'use', id: o.id, response: key.use(o.options, lie) }, t); };
const add = async (key, name, t, lie) => { const o = await ask('add', t); return keyCall('check', { kind: 'add', id: o.id, name, response: key.add(o.options, lie) }, t); };
const isIn = async (t) => (await rpc('whoami', {}, t)).body.owner;
let token; const [blue, spare] = [1, 2].map(() => softwareKey(site.domain, site.address));
await step('the owner sets up two keys and an emergency key, and only then gets in', async () => {
  token = await signIn(owner.email);
  assert.deepEqual((await rpc('whoami', {}, token)).body, { owner: false, needs_second_step: true, setup: true });
  for (const [fn, args] of CALLS) refused(await rpc(fn, args, token), fn);
  refused(await keyCall('options', { kind: 'add' }, token), 'a key before the address is saved');
  await keys('site', site, token);
  refused(await add(softwareKey(site.domain, site.address), 'No PIN', token, { pin: false }), 'a new key without its PIN');
  refused(await add(softwareKey(site.domain, 'https://evil.example'), 'Elsewhere', token), 'a key made at another address');
  for (const [k, name] of [[blue, 'Blue'], [spare, 'Spare']]) { assert.equal((await add(k, name, token)).status, 200); const r = await show(k, token); assert.equal(r.status, 200, JSON.stringify(r.body)); }
  assert.equal(await isIn(token), false);
  const { key } = await keys('make_emergency', {}, token); assert.equal((await keys('test_emergency', { key }, token)).result, 'right');
  await keys('finish', { keys: (await keys('state', {}, token)).keys.map((k) => k.id) }, token);
  assert.equal(await isIn(token), true); assert.equal((await rpc('read', { action: 'dashboard', args: {} }, token)).status, 200);
});
await step('with only the password: no records, no new key, and no trick with a key works', async () => {
  const t = await signIn(owner.email), no = async (r, what, why) => { const x = await r; refused(x, what); assert.match(x.body.error ?? x.body.message ?? x.body.msg ?? '', why, what); assert.equal(await isIn(t), false, what); };
  for (const [fn, args] of CALLS) refused(await rpc(fn, args, t), fn);
  await no(keyCall('options', { kind: 'add' }, t), 'adding a key', /^key_first/);
  await no(rpc('keys', { action: 'make_emergency', args: {} }, t), 'a new emergency key', /^key_first/);
  await no(show(blue, t, { pin: false }), 'a key without its PIN', /^not_accepted/);
  await no(show(blue, t, { at: 'https://evil.example' }), 'a key used at another address', /^not_accepted/);
  await no(show(blue, t, { rp: 'evil.example' }), 'a key for another domain', /^not_accepted/);
  await no(show(blue, t, { tamper: true }), 'a broken signature', /^not_accepted/);
  await no(show(blue, t, { counter: 1 }), 'a copied key', /^copied_key/);
  await no(show(softwareKey(site.domain, site.address), t), 'a key that was never added', /^unknown_key/);
  const theirs = await ask('use', token), mine = await ask('use', t);
  await no(keyCall('check', { kind: 'use', id: theirs.id, response: blue.use(theirs.options) }, t), "another session's challenge", /^too_late/);
  await no(keyCall('check', { kind: 'use', id: mine.id, response: blue.use(theirs.options) }, t), 'an answer to another challenge', /^not_accepted/);
  await no(keyCall('options', { kind: 'use' }, anon), 'nobody', /^not_owner/); await no(keyCall('options', { kind: 'use' }, (await signIn(stranger.email))), 'a stranger', /^not_owner/);
  for (const who of [anon, t]) refused(await rpc('key_check', { action: 'shown', p_user: owner.id, p_session: '00000000-0000-4000-8000-000000000001', args: {} }, who), 'marking a session by hand');
  const o = await ask('use', t), once = { kind: 'use', id: o.id, response: blue.use(o.options) };
  assert.equal((await keyCall('check', once, t)).status, 200); assert.equal(await isIn(t), true);
  refused(await keyCall('check', once, t), 'the same answer twice');
  await http('/auth/v1/logout?scope=local', { token: t, body: {} }); refused(await keyCall('options', { kind: 'use' }, t), 'a session that was signed out');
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
await step('on screen: the whole setup, signing in with a key, the emergency key, and removing a key', async () => {
  const e = { ...process.env, VITE_SUPABASE_URL: url, VITE_SUPABASE_KEY: anon }, dir = '../node_modules/.stack-build';
  execFileSync('npx', ['vite', 'build', 'web', '--outDir', dir, '--emptyOutDir'], { env: e, stdio: 'ignore' });
  const server = spawn('node', ['node_modules/vite/bin/vite.js', 'preview', 'web', '--outDir', dir, '--port', '4180', '--strictPort'], { stdio: 'ignore' });
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    for (let i = 0; i < 50 && !(await fetch('http://localhost:4180').catch(() => null)); i++) await new Promise((r) => setTimeout(r, 200));
    const page = await browser.newPage(); page.setDefaultTimeout(15_000); await page.addInitScript(limitBrowser); await page.goto('http://localhost:4180');
    const login = async () => { await page.getByLabel('Email').fill(screen.email); await page.getByLabel('Password').fill(password); await page.getByRole('button', { name: 'Sign in' }).click(); };
    const button = (name, exact = true) => page.getByRole('button', { name, exact }), menu = () => page.getByRole('navigation', { name: 'Main' }).waitFor(), says = (text) => page.getByText(text).first().waitFor();
    // Chromium's own pretend key: it has a PIN and touches itself
    const cdp = await page.context().newCDPSession(page); await cdp.send('WebAuthn.enable');
    const plugIn = async () => (await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'usb', hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })).authenticatorId;
    const unplug = (authenticatorId) => cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
    await login(); await page.getByRole('heading', { name: 'Set up your sign-in' }).waitFor();
    await button('Save address').click(); await says('Address saved');
    const first = async (name) => { await page.getByLabel('Name for the new key').fill(name); await button('Add a key').click(); await says('Key added'); await button(`Test ${name}`).click(); await says(`${name} works`); };
    const blueKey = await plugIn(); await first('Blue'); const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId: blueKey }); await unplug(blueKey);
    const spareKey = await plugIn(); await first('Spare');
    assert.ok(await button('Require password and key').isDisabled());
    await button('Make an emergency key').click(); const emergency = await page.locator('code.key').textContent();
    await page.getByLabel('Emergency key, to test it').fill(emergency); await button('Test it').click(); await says('The emergency key works');
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/setup.png`, fullPage: true });
    for (const k of ['Blue', 'Spare']) await page.getByLabel(`${k} is mine`).check();
    await button('Require password and key').click(); await menu();
    const signOut = async () => { await page.goto('http://localhost:4180/#/settings/security'); await button('Sign out').click(); await page.getByLabel('Password').waitFor(); };
    await signOut(); await login(); await button('Use my security key').waitFor(); if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/key.png` });
    await button('Use my security key').click(); await menu();
    // the other key, then remove it: the session it opened is locked at once
    await signOut(); await unplug(spareKey); const again = await plugIn(); await cdp.send('WebAuthn.addCredential', { authenticatorId: again, credential: credentials[0] });
    await login(); await button('Use my security key').click(); await menu(); await page.goto('http://localhost:4180/#/settings/security');
    await button('Remove Blue').click(); await button('Remove Blue').click(); await button('Use my security key').waitFor();
    // no key left in hand
    await page.getByText('Lost your keys?').click(); await page.getByLabel('Emergency key').fill('wrong'); await button('Use the emergency key').click(); await says('That is not the emergency key.');
    await page.getByLabel('Emergency key').fill(emergency); await button('Use the emergency key').click(); await says('You have none yet.');
  } catch (e) { console.error(await browser.contexts()[0]?.pages()[0]?.innerText('body')); throw e; }
  finally { await browser.close(); server.kill(); }
});
console.log(`${n} checks passed`);
