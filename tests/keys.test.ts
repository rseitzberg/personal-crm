import { beforeEach, describe, expect, test } from 'vitest';
import { freshCrm, OWNER, SESSION } from './db';

// The database's half of signing in with a security key. The signature itself is checked in scripts/test-stack.mjs, with a real function and a virtual key.
let crm: Awaited<ReturnType<typeof freshCrm>>;
const other = '00000000-0000-4000-8000-0000000000bb', later = { sub: OWNER, session_id: other };
const keys = (action: string, args: object = {}, claims: object = crm.me) => crm.as('authenticated', claims, 'select crm_api.keys($1, $2) r', [action, args]);
const check = (action: string, args: object = {}, session = SESSION, user = OWNER) => crm.as('service_role', {}, 'select crm_api.key_check($1, $2, $3, $4) r', [action, user, session, args]);
const inside = (claims: object) => crm.read('dashboard', {}, claims).then(() => true, () => false);
const site = { domain: 'example.com', address: 'https://crm.example.com' };
const add = async (name: string, session = SESSION) => { await check('add', { credential_id: `cred-${name}`, public_key: 'pk', counter: 0, name }, session); return (await crm.pg.query<any>('select id from crm.keys where name = $1', [name])).rows[0].id as string; };
const show = (key_id: string, counter = 0, session = SESSION) => check('shown', { key_id, counter }, session);
/** Back to a first sign-in: nothing set up. */
const blank = () => crm.pg.exec('update crm.owners set keys_on_at = null; delete from crm.key_sessions;');
async function setUp() {
  await blank(); await keys('site', site);
  const a = await add('A'), b = await add('B'); await show(a); await show(b);
  const { key } = await keys('make_emergency'); await keys('test_emergency', { key });
  return { a, b, key: key as string };
}
beforeEach(async () => { crm = await freshCrm(); }, 60_000);

describe('setting up', () => {
  test('until it is finished, the password opens only the setup, and each step is needed', async () => {
    await blank();
    const whoami = () => crm.as('authenticated', crm.me, 'select crm_api.whoami() r');
    expect(await whoami()).toEqual({ owner: false, needs_second_step: true, setup: true });
    await expect(check('begin', { kind: 'add' })).rejects.toThrow('no_site');
    await keys('site', site);
    const a = await add('A'); await show(a);
    expect(await inside(crm.me)).toBe(false); // a key alone does not open it either
    await expect(keys('finish', { keys: [a] })).rejects.toThrow('two_keys');
    const b = await add('B');
    await expect(keys('finish', { keys: [a, b] })).rejects.toThrow('untested');
    await show(b);
    await expect(keys('finish', { keys: [a, b] })).rejects.toThrow('emergency');
    const { key } = await keys('make_emergency');
    await expect(keys('finish', { keys: [a, b] })).rejects.toThrow('emergency');
    expect((await keys('test_emergency', { key: key.toUpperCase().replace(/(.{5})/g, '$1 ') })).result).toBe('right');
    await expect(keys('finish', { keys: [a] })).rejects.toThrow('confirm_keys');
    await expect(keys('finish', { keys: [a, b] }, later)).rejects.toThrow('key_first');
    await keys('finish', { keys: [b, a] });
    expect(await whoami()).toEqual({ owner: true, needs_second_step: false, setup: false });
    expect(await inside(crm.me)).toBe(true); expect(await inside(later)).toBe(false);
  });

  test('the address must be on the key domain, and the domain is fixed while there are keys', async () => {
    await blank();
    for (const [domain, address] of [['example.com', 'https://badexample.com'], ['example.com', 'http://crm.example.com'], ['https://example.com', 'https://example.com'], ['example.com', 'https://example.com/x'], ['', '']])
      await expect(keys('site', { domain, address })).rejects.toThrow('bad_value');
    await keys('site', { domain: 'Example.com', address: 'https://CRM.example.com/' });
    expect((await keys('state')).site).toEqual(site);
    await add('A');
    await expect(keys('site', { domain: 'example.org', address: 'https://example.org' })).rejects.toThrow('has_keys');
    await keys('site', { ...site, address: 'https://people.example.com' });
  });
});

describe('once it is on', () => {
  test('a password alone learns and changes nothing', async () => {
    const { a, b } = await setUp(); await keys('finish', { keys: [a, b] });
    expect(await keys('state', {}, later)).toEqual({ on: true, shown: false });
    for (const [action, args] of [['site', site], ['remove', { id: a }], ['make_emergency', {}], ['test_emergency', { key: 'x' }], ['finish', { keys: [a, b] }]] as const) await expect(keys(action, args, later)).rejects.toThrow('key_first');
    await expect(check('begin', { kind: 'add' }, other)).rejects.toThrow('key_first');
    await expect(add('C', other)).rejects.toThrow('key_first');
    await show(a, 0, other); expect(await inside(later)).toBe(true);
    await keys('forget', {}, later); expect(await inside(later)).toBe(false); expect(await inside(crm.me)).toBe(true);
  });

  test('removing a key locks what it opened; the last one stays', async () => {
    const { a, b } = await setUp(); await keys('finish', { keys: [a, b] });
    await show(a, 0, other); await keys('remove', { id: a });
    expect(await inside(later)).toBe(false); expect(await inside(crm.me)).toBe(true);
    await expect(keys('remove', { id: b })).rejects.toThrow('last_key');
    expect((await keys('state')).log[0].what).toBe('Key removed: A');
  });

  test('the emergency key works once, and five wrong tries lock it', async () => {
    const { a, b, key } = await setUp(); await keys('finish', { keys: [a, b] });
    const tryIt = async (k: string) => (await keys('use_emergency', { key: k }, later)).result;
    for (const answer of ['wrong', 'wrong', 'wrong', 'wrong', 'locked']) expect(await tryIt('nope')).toBe(answer);
    expect(await tryIt(key)).toBe('locked'); expect(await inside(later)).toBe(false);
    await crm.pg.exec(`update crm.emergency_keys set locked_until = now() - interval '1 minute'`);
    expect(await tryIt(key)).toBe('right'); expect(await inside(later)).toBe(true);
    expect(await tryIt(key)).toBe('none');
    expect((await keys('state', {}, later)).emergency).toMatchObject({ exists: false, tested: false });
    expect((await crm.pg.query<any>('select hash || salt h from crm.emergency_keys')).rows[0].h).not.toContain(key);
  });
});

describe('challenges and copies', () => {
  test('a challenge works once, soon, and only for its own session and purpose', async () => {
    await setUp();
    const take = (id: string, kind = 'use', session = SESSION) => check('take', { id, kind, credential_id: 'cred-A' }, session), begin = async () => (await check('begin', { kind: 'use' })).id;
    const id = await begin();
    await expect(take(id, 'add')).rejects.toThrow('too_late'); await expect(take(id, 'use', other)).rejects.toThrow('too_late');
    expect((await take(id)).key).toMatchObject({ public_key: 'pk' });
    await expect(take(id)).rejects.toThrow('too_late');
    const old = await begin(); await crm.pg.exec(`update crm.key_challenges set expires_at = now() - interval '1 second'`); await expect(take(old)).rejects.toThrow('too_late');
    const first = await begin(); await begin(); await expect(take(first)).rejects.toThrow('too_late');
  });

  test('a key whose counter did not go up is refused', async () => {
    const { a } = await setUp(); await show(a, 7);
    for (const n of [7, 3, 0]) await expect(show(a, n)).rejects.toThrow('copied_key');
    await show(a, 8);
  });

  test('only the key function may mark a session, and only for an owner', async () => {
    for (const role of ['anon', 'authenticated']) await expect(crm.as(role, crm.me, `select crm_api.key_check('begin', $1, $2, '{"kind":"use"}') r`, [OWNER, SESSION])).rejects.toThrow('permission denied');
    await expect(crm.as('service_role', {}, `select crm_api.read('dashboard') r`)).rejects.toThrow('permission denied');
    await expect(check('begin', { kind: 'use' }, SESSION, other)).rejects.toThrow('not_owner');
    for (const claims of [{}, { sub: other, session_id: SESSION }, { ...crm.me, client_id: 'x' }, { sub: OWNER }]) await expect(keys('state', {}, claims)).rejects.toThrow(/not_owner|permission denied/);
  });
});
