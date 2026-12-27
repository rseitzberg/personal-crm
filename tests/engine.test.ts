import { beforeEach, describe, expect, test } from 'vitest';
import { freshCrm, OWNER, SESSION } from './db';

let crm: Awaited<ReturnType<typeof freshCrm>>;
beforeEach(async () => { crm = await freshCrm(); }, 60_000);
const kinds = async (object: string, id: string) => (await crm.read('timeline', { object, id })).items.map((i: any) => i.kind);

describe('who gets in', () => {
  test('only the owner, with the second step, reads or writes', async () => {
    await expect(crm.read('dashboard', {}, {})).rejects.toThrow('not_owner');
    await expect(crm.read('dashboard', {}, { sub: '00000000-0000-4000-8000-000000000002', session_id: SESSION })).rejects.toThrow('not_owner');
    await expect(crm.read('dashboard', {}, { sub: OWNER, session_id: '00000000-0000-4000-8000-0000000000ab', aal: 'aal2' })).rejects.toThrow('not_owner');
    // a bot signed in through OAuth carries the owner's id
    await expect(crm.read('dashboard', {}, { ...crm.me, client_id: 'x' })).rejects.toThrow('not_owner');
    expect((await crm.read('dashboard')).counts.contacts).toBe(0);
  });

  test('signed-out callers reach no table and no inner function', async () => {
    const tables = (await crm.pg.query<{ t: string }>(`select tablename t from pg_tables where schemaname = 'crm'`)).rows;
    expect(tables.length).toBeGreaterThan(15);
    for (const role of ['anon', 'authenticated']) {
      for (const { t } of tables) await expect(crm.as(role, crm.me, `select count(*) r from crm.${t}`)).rejects.toThrow('permission denied');
      await expect(crm.as(role, crm.me, `select crm.r_dashboard('{}') r`)).rejects.toThrow('permission denied');
    }
    for (const f of [`crm_api.read('dashboard')`, `crm_api.write('[]')`, `crm_api.undo(gen_random_uuid())`, `crm_api.manage('add_bot')`, `crm_api.whoami()`])
      await expect(crm.as('anon', {}, `select ${f} r`)).rejects.toThrow('permission denied');
  });

  test('every table has row-level security and no function is open to everyone', async () => {
    const open = await crm.pg.query(`select relname from pg_class c join pg_namespace n on n.oid = relnamespace where nspname = 'crm' and relkind = 'r' and not relrowsecurity`);
    expect(open.rows).toEqual([]);
    // forced, so that it holds for the owner of the tables too, with the one policy that lets our own role in
    const unforced = await crm.pg.query(`select relname from pg_class c join pg_namespace n on n.oid = relnamespace where nspname in ('crm', 'crm_api') and relkind in ('r', 'p')
      and (not relforcerowsecurity or (select array_agg(polname || ':' || polroles::regrole[]::text) from pg_policy where polrelid = c.oid) is distinct from array['ours:{crm_migrator}'])`);
    expect(unforced.rows).toEqual([]);
    expect((await crm.pg.query(`select relname from pg_class c join pg_namespace n on n.oid = relnamespace where nspname = 'crm_api' and relkind in ('r', 'p', 'v', 'm', 'f')`)).rows).toEqual([]);
    const pub = await crm.pg.query(`select proname from pg_proc p join pg_namespace n on n.oid = pronamespace where nspname in ('crm', 'crm_api')
      and exists (select 1 from aclexplode(coalesce(proacl, acldefault('f', proowner))) a where a.grantee = 0)`);
    expect(pub.rows).toEqual([]);
    const loose = await crm.pg.query(`select proname from pg_proc p join pg_namespace n on n.oid = pronamespace where nspname = 'crm_api' and (not prosecdef or proconfig is null)`);
    expect(loose.rows).toEqual([]);
  });
});

describe('records', () => {
  test('two people may share an email, and an upsert tells them apart', async () => {
    const a = await crm.make('contact', { first_name: 'Ana', email: 'Home@Mail.example ' });
    const r = await crm.write([{ op: 'create', object: 'contact', values: { first_name: 'Ben', email: 'home@mail.example' } }]);
    expect(r.results[0].possible_duplicates[0]).toMatchObject({ id: a, same: 'email' });
    const up = await crm.write([{ op: 'upsert', object: 'contact', values: { first_name: 'ana', email: 'home@mail.example', job_title: 'Chef' } }]);
    expect(up.results[0]).toMatchObject({ id: a, created: false });
    await expect(crm.write([{ op: 'upsert', object: 'contact', values: { email: 'home@mail.example', job_title: 'x' } }])).rejects.toThrow('ambiguous_match');
  });

  test('upsert matches a phone however it is written, and can protect what is there', async () => {
    const id = await crm.make('contact', { first_name: 'Lu', phone: '+1 (312) 555-0123', job_title: 'Owner' });
    const r = await crm.write([{ op: 'upsert', object: 'contact', keep_existing: true, values: { phone: '312.555.0123', job_title: 'Chef', address: '1 Pier' } }]);
    expect(r.results[0]).toMatchObject({ id, created: false });
    expect(await crm.rec('contact', id)).toMatchObject({ job_title: 'Owner', address: '1 Pier', phone: '+1 (312) 555-0123' });
  });

  test('companies are unique by domain, however it is written', async () => {
    const id = await crm.make('company', { name: 'Harbor', website: 'https://www.harbor.example/about' });
    expect((await crm.rec('company', id)).domain).toBe('harbor.example');
    await expect(crm.make('company', { name: 'Other', domain: 'harbor.example' })).rejects.toThrow('taken');
    const r = await crm.write([{ op: 'upsert', object: 'company', values: { name: 'Harbor Inc', domain: 'HARBOR.example' } }]);
    expect(r.results[0]).toMatchObject({ id, created: false });
    // same name but a different domain is a different company
    const s = await crm.write([{ op: 'upsert', object: 'company', values: { name: 'Harbor Inc', domain: 'other.example' } }]);
    expect(s.results[0].created).toBe(true);
  });

  test('one bad step saves nothing', async () => {
    await expect(crm.write([
      { op: 'create', object: 'contact', values: { first_name: 'A' } },
      { op: 'create', object: 'contact', values: { first_name: 'B', lifecycle_stage: 'nope' } }])).rejects.toThrow(/step 2: bad_value: lifecycle_stage must be one of/);
    expect((await crm.read('list', { object: 'contact' })).total).toBe(0);
    await expect(crm.make('contact', { nickname: 'x' })).rejects.toThrow('unknown_field');
    await expect(crm.make('contact', { job_title: 'x' })).rejects.toThrow('a contact needs a name');
    await expect(crm.make('contact', { first_name: 'A', birthday: '2020-13-45' })).rejects.toThrow('bad_value');
  });

  test('links: the first company is primary, and a new primary replaces it', async () => {
    const c = await crm.make('contact', { first_name: 'A' }), x = await crm.make('company', { name: 'X' }), y = await crm.make('company', { name: 'Y' });
    const link = (id: string, primary?: boolean) => crm.write([{ op: 'link', a: { object: 'contact', id: c }, b: { object: 'company', id }, primary }]);
    await link(x); await link(y);
    let links = (await crm.read('record', { object: 'contact', id: c })).links;
    expect(links.map((l: any) => [l.title, l.primary])).toEqual([['X', true], ['Y', false]]);
    await link(y, true);
    links = (await crm.read('record', { object: 'contact', id: c })).links;
    expect(links.map((l: any) => [l.title, l.primary])).toEqual([['Y', true], ['X', false]]);
    expect((await crm.read('record', { object: 'company', id: y })).links[0].title).toBe('A');
    await expect(crm.write([{ op: 'link', a: { object: 'contact', id: c }, b: { object: 'contact', id: c } }])).rejects.toThrow('bad_link');
  });
});

describe('fields and pipelines made on the fly', () => {
  test('a custom field works everywhere at once', async () => {
    await crm.write([{ op: 'create_field', object: 'contact', label: 'Units serviced', type: 'number' },
      { op: 'create_field', object: 'contact', label: 'Tier', type: 'enum', options: ['Gold', 'Silver'] }]);
    const id = await crm.make('contact', { first_name: 'A', units_serviced: '1,200', tier: 'gold' });
    await crm.make('contact', { first_name: 'B', units_serviced: 30 });
    expect(await crm.rec('contact', id)).toMatchObject({ units_serviced: 1200, tier: 'gold' });
    const f = await crm.read('list', { object: 'contact', filter: { field: 'units_serviced', op: 'gt', value: 100 }, sort: [{ field: 'units_serviced', dir: 'desc' }] });
    expect(f.rows.map((r: any) => r.first_name)).toEqual(['A']);
    await expect(crm.write([{ op: 'update_field', object: 'contact', key: 'tier', options: ['Silver'] }])).rejects.toThrow('in_use');
    await crm.write([{ op: 'update_field', object: 'contact', key: 'tier', label: 'Level', options: ['Gold', 'Silver', 'Bronze'] }]);
    expect((await crm.read('schema')).fields.contact.find((x: any) => x.key === 'tier')).toMatchObject({ label: 'Level' });
    await expect(crm.write([{ op: 'create_field', object: 'contact', label: 'Email' }])).rejects.toThrow('taken');
  });

  test('a stage decides the status, and must belong to the pipeline', async () => {
    await crm.write([{ op: 'create_pipeline', name: 'Partners', stages: ['Idea', { name: 'Signed', kind: 'won' }] }]);
    const d = await crm.make('deal', { name: 'D', stage_id: 'proposal sent', amount: '$1,500.50' });
    expect(await crm.rec('deal', d)).toMatchObject({ status: 'open', amount: 1500.5 });
    await crm.write([{ op: 'update', object: 'deal', id: d, values: { stage_id: 'Won' } }]);
    expect(await crm.rec('deal', d)).toMatchObject({ status: 'won' });
    expect((await crm.rec('deal', d)).closed_at).toBeTruthy();
    expect(await kinds('deal', d)).toEqual(['stage_changed', 'created']);
    await crm.write([{ op: 'update', object: 'deal', id: d, values: { pipeline_id: 'Partners' } }]);
    expect((await crm.rec('deal', d)).links_).toMatchObject({ pipeline: 'Partners', stage: 'Idea' });
    await expect(crm.write([{ op: 'update', object: 'deal', id: d, values: { stage_id: 'Proposal sent', pipeline_id: 'Partners' } }])).rejects.toThrow('no stage');
    await expect(crm.write([{ op: 'update', object: 'deal', id: d, values: { status: 'won' } }])).rejects.toThrow('read_only');
  });
});

describe('timeline', () => {
  test('finishing a task shows on every record it is linked to', async () => {
    const c = await crm.make('contact', { first_name: 'A' }), o = await crm.make('company', { name: 'X' }), d = await crm.make('deal', { name: 'D' });
    const t = await crm.make('task', { title: 'Call A', task_type: 'call', contact_id: c, company_id: o, deal_id: d });
    await crm.write([{ op: 'complete_task', id: t, outcome: 'reached', text: 'Went well' }]);
    for (const [k, id] of [['contact', c], ['company', o], ['deal', d]]) expect(await kinds(k, id)).toEqual(expect.arrayContaining(['task_completed', 'call', 'task_created']));
    expect(await crm.rec('task', t)).toMatchObject({ status: 'completed', outcome: 'reached' });
  });

  test('entries cannot be edited or deleted, even by the database owner', async () => {
    await crm.make('contact', { first_name: 'A' });
    await expect(crm.pg.query(`update crm.activities set title = 'x'`)).rejects.toThrow('history_is_permanent');
    await expect(crm.pg.query(`delete from crm.activities`)).rejects.toThrow(/history_is_permanent|foreign key/);
  });
});

describe('merging', () => {
  test('keeps everything, follows the old id, and can be undone', async () => {
    const a = await crm.make('contact', { first_name: 'Ana', email: 'a@x.example' });
    const b = await crm.make('contact', { first_name: 'Anna', email: 'b@x.example', phone: '312 555 0100' });
    const o = await crm.make('company', { name: 'X' });
    await crm.write([{ op: 'link', a: { object: 'contact', id: b }, b: { object: 'company', id: o } }, { op: 'log', text: 'from b', on: [{ object: 'contact', id: b }] }]);
    const t = await crm.make('task', { title: 'T', contact_id: b });
    const m = await crm.write([{ op: 'merge', object: 'contact', keep: a, lose: b }]);
    const r = await crm.read('record', { object: 'contact', id: b });
    expect(r).toMatchObject({ moved: true, record: { id: a, first_name: 'Ana', phone: '312 555 0100', more_emails: ['b@x.example'] } });
    expect(r.links.map((l: any) => l.title)).toEqual(['X']);
    expect((await crm.rec('task', t)).contact_id).toBe(a);
    expect(await kinds('contact', a)).toContain('note');
    await crm.undo(m.review_id);
    expect(await crm.rec('contact', b)).toMatchObject({ id: b, first_name: 'Anna' });
    expect(await crm.rec('contact', a)).toMatchObject({ phone: null, more_emails: [] });
    expect((await crm.read('record', { object: 'contact', id: b })).links).toHaveLength(1);
    expect((await crm.read('record', { object: 'contact', id: a })).links).toHaveLength(0);
    expect((await crm.rec('task', t)).contact_id).toBe(b);
    expect(await kinds('contact', a)).not.toContain('note');
    expect(await kinds('contact', b)).toContain('note');
  });

  test('a company domain moves over', async () => {
    const a = await crm.make('company', { name: 'X' }), b = await crm.make('company', { name: 'X Inc', domain: 'x.example' });
    await crm.write([{ op: 'merge', object: 'company', keep: a, lose: b }]);
    expect(await crm.rec('company', a)).toMatchObject({ name: 'X', domain: 'x.example' });
  });
});

describe('undo', () => {
  test('puts back updates, custom values, stages, tasks and archived records', async () => {
    await crm.write([{ op: 'create_field', object: 'contact', label: 'Tier' }]);
    const c = await crm.make('contact', { first_name: 'A', job_title: 'Chef', tier: 'one' });
    const u = await crm.write([{ op: 'update', object: 'contact', id: c, values: { job_title: 'Owner', tier: 'two', address: 'Pier' } }]);
    await crm.undo(u.review_id);
    const r = await crm.rec('contact', c);
    expect(r).toMatchObject({ job_title: 'Chef', tier: 'one', address: null });
    const d = await crm.make('deal', { name: 'D' });
    await crm.undo((await crm.write([{ op: 'update', object: 'deal', id: d, values: { stage_id: 'Won' } }])).review_id);
    expect(await crm.rec('deal', d)).toMatchObject({ status: 'open', closed_at: null });
    const t = await crm.make('task', { title: 'T' });
    await crm.undo((await crm.write([{ op: 'complete_task', id: t }])).review_id);
    expect(await crm.rec('task', t)).toMatchObject({ status: 'pending', completed_at: null });
    await crm.undo((await crm.write([{ op: 'archive', object: 'contact', id: c }])).review_id);
    expect((await crm.read('list', { object: 'contact' })).total).toBe(1);
  });

  test('refuses when someone changed the same thing since, but not something else', async () => {
    const c = await crm.make('contact', { first_name: 'A', job_title: 'Chef' });
    const u = await crm.write([{ op: 'update', object: 'contact', id: c, values: { job_title: 'Owner' } }]);
    await crm.write([{ op: 'update', object: 'contact', id: c, values: { address: 'Pier' } }]);
    await crm.undo(u.review_id);
    expect(await crm.rec('contact', c)).toMatchObject({ job_title: 'Chef', address: 'Pier' });
    const v = await crm.write([{ op: 'update', object: 'contact', id: c, values: { job_title: 'Owner' } }]);
    await crm.write([{ op: 'update', object: 'contact', id: c, values: { job_title: 'Boss' } }]);
    await expect(crm.undo(v.review_id)).rejects.toThrow('changed_since');
    expect((await crm.rec('contact', c)).job_title).toBe('Boss');
  });

  test('takes back created records, links, notes, fields and pipelines', async () => {
    const m = await crm.write([
      { op: 'create', object: 'contact', ref: 'c', values: { first_name: 'A' } }, { op: 'create', object: 'company', ref: 'o', values: { name: 'X' } },
      { op: 'link', a: { object: 'contact', id: '$c' }, b: { object: 'company', id: '$o' } }, { op: 'log', text: 'hi', on: [{ object: 'contact', id: '$c' }] },
      { op: 'create_field', object: 'deal', label: 'Zed' }, { op: 'create_pipeline', name: 'P2' }]);
    await crm.undo(m.review_id);
    expect((await crm.read('dashboard')).counts).toEqual({ contacts: 0, companies: 0 });
    const s = await crm.read('schema');
    expect(s.pipelines).toHaveLength(1);
    expect(s.fields.deal.some((f: any) => f.key === 'zed')).toBe(false);
    expect((await crm.read('timeline', { kinds: ['note'] })).items).toEqual([]);
    await expect(crm.undo(m.review_id)).rejects.toThrow('cannot_undo');
  });
});

describe('bots', () => {
  let key: string;
  const submit = (ops: object[], meta: object = {}) => crm.bot(key, 'submit', { ops, ...meta });
  beforeEach(async () => { key = (await crm.manage('add_bot', { name: 'Scout' })).key; });

  test('everyday changes save at once, with the bot named', async () => {
    const r = await submit([{ op: 'create', object: 'contact', ref: 'c', values: { first_name: 'A' } },
      { op: 'create', object: 'task', values: { title: 'Call A', contact_id: '$c', reasoning: 'Because', suggested_script: 'Hello' } }], { asked_by: 'Research' });
    expect(r.status).toBe('approved');
    const t = (await crm.read('list', { object: 'task', filter: { field: 'source_agent', op: 'not_empty' } })).rows[0];
    expect(t).toMatchObject({ source_agent: 'Scout', created_by: 'Scout', reasoning: 'Because', assigned_to: OWNER });
    expect((await crm.read('changes', { by_kind: 'bot' }))[0]).toMatchObject({ by: 'Scout', asked_by: 'Research', status: 'applied' });
    await crm.undo(r.review_id);
    expect((await crm.read('dashboard')).counts.contacts).toBe(0);
  });

  test('deleting, merging and big batches wait, change nothing, and show what they would do', async () => {
    const a = await crm.make('contact', { first_name: 'A' }), b = await crm.make('contact', { first_name: 'B' });
    const m = await submit([{ op: 'merge', object: 'contact', keep: a, lose: b }]);
    expect(m).toMatchObject({ status: 'pending', waits_for: ['merge'] });
    expect((await submit([{ op: 'archive', object: 'contact', id: a }])).waits_for).toEqual(['delete']);
    expect((await crm.read('list', { object: 'contact' })).total).toBe(2);
    const many = await submit(Array.from({ length: 11 }, (_, i) => ({ op: 'create', object: 'contact', values: { first_name: `N${i}` } })));
    expect(many).toMatchObject({ status: 'pending', waits_for: ['big_batch'] });
    expect((await crm.read('change', { id: many.review_id })).rows).toHaveLength(11);
    expect((await crm.read('dashboard')).waiting).toBe(3);
    expect(await crm.decide(many.review_id, true)).toMatchObject({ status: 'approved' });
    expect((await crm.read('list', { object: 'contact' })).total).toBe(13);
    expect((await crm.read('list', { object: 'contact' })).rows[2].created_by).toBe('Scout');
    await crm.decide(m.review_id, false);
    expect((await crm.bot(key, 'status', { review_id: m.review_id })).status).toBe('rejected');
  });

  test('many small batches count as one big one', async () => {
    const names = 'Ada Bo Cy Di Ed Flo Gus Hal Ivy Jo Kim'.split(' ');
    for (let i = 0; i < 10; i++) expect((await submit([{ op: 'create', object: 'contact', values: { first_name: names[i] } }])).status).toBe('approved');
    expect((await submit([{ op: 'create', object: 'contact', values: { first_name: names[10] } }])).status).toBe('pending');
  });

  test('the owner can edit before approving, and a repeat never overwrites it', async () => {
    await crm.manage('set', { key: 'approval', value: { details: 'ask' } });
    const ops = [{ op: 'create', object: 'contact', values: { first_name: 'Jon' } }];
    const r = await submit(ops, { source_ref: 'qp:task:1' });
    expect(r).toMatchObject({ status: 'pending', waits_for: ['details'] });
    const done = await crm.decide(r.review_id, true, [{ op: 'create', object: 'contact', values: { first_name: 'John' } }]);
    expect(done).toMatchObject({ status: 'approved', edited: true });
    const again = await submit(ops, { source_ref: 'qp:task:1' });
    expect(again.review_id).toBe(r.review_id);
    expect((await crm.read('list', { object: 'contact' })).rows.map((x: any) => x.first_name)).toEqual(['John']);
  });

  test('an approval that no longer fits fails safely and can be tried again', async () => {
    const c = await crm.make('contact', { first_name: 'A' }), d = await crm.make('contact', { first_name: 'B' });
    const r = await submit([{ op: 'merge', object: 'contact', keep: c, lose: d }]);
    const gone = await crm.write([{ op: 'archive', object: 'contact', id: d }]);
    expect((await crm.decide(r.review_id, true)).status).toBe('failed');
    await crm.undo(gone.review_id);
    expect((await crm.decide(r.review_id, true)).status).toBe('approved');
  });

  test('a bot cannot approve, undo, make keys, see others or outlive its key', async () => {
    for (const a of ['decide', 'undo', 'manage', 'add_bot', 'settings', 'bots', 'changes', 'change']) await expect(crm.bot(key, a, {})).rejects.toThrow('unknown_action');
    const other = (await crm.manage('add_bot', { name: 'Other' }));
    const r = await submit([{ op: 'create', object: 'contact', values: { first_name: 'A' } }], { source_ref: 's' });
    await expect(crm.bot(other.key, 'status', { review_id: r.review_id })).rejects.toThrow('not_found');
    await expect(crm.bot(other.key, 'submit', { ops: [{ op: 'log', text: 'x', on: [] }], source_ref: 's' })).rejects.toThrow('taken');
    await crm.manage('revoke_bot', { id: other.id });
    for (const k of [other.key, '', 'crm_nope']) await expect(crm.bot(k, 'schema')).rejects.toThrow('bad_key');
    const stored = JSON.stringify((await crm.pg.query('select * from crm.bots')).rows);
    expect(stored).not.toContain(key);
    const reader = (await crm.manage('add_bot', { name: 'Reader', can_write: false })).key;
    await expect(crm.bot(reader, 'submit', { ops: [] })).rejects.toThrow('read_only');
    expect((await crm.read('bots')).find((b: any) => b.name === 'Scout').lookups_today).toBeGreaterThan(0);
  });

  test('a bot cannot pose as the owner through its own words', async () => {
    const c = await crm.make('contact', { first_name: 'A' });
    const r = await submit([{ op: 'log', text: 'hi', on: [{ object: 'contact', id: c }], actor: 'Sam', created_by: 'Sam' }], { actor: 'Sam', actor_kind: 'owner' });
    expect(r.status).toBe('approved');
    expect((await crm.read('timeline', { object: 'contact', id: c, kinds: ['note'] })).items[0]).toMatchObject({ by: 'Scout', by_kind: 'bot' });
    await expect(submit([{ op: 'create', object: 'task', values: { title: 'x', source_agent: 'Sam' } }])).rejects.toThrow('read_only');
  });

  test('events let another system keep up without missing any', async () => {
    const c = await crm.make('contact', { first_name: 'A' });
    const one = await crm.bot(key, 'events', {});
    expect(one.events.map((e: any) => e.kind)).toEqual(['created']);
    await crm.write([{ op: 'log', text: 'n', on: [{ object: 'contact', id: c }] }]);
    const two = await crm.bot(key, 'events', { after: one.next });
    expect(two.events.map((e: any) => e.kind)).toEqual(['note']);
    expect((await crm.bot(key, 'events', { after: two.next })).next).toBe(two.next);
  });
});

describe('finding things', () => {
  test('grouped filters, linked records, search and dates', async () => {
    const o = await crm.make('company', { name: 'Harbor' });
    const a = await crm.make('contact', { first_name: 'Ana', last_name: "O'Neil", lifecycle_stage: 'lead', phone: '+1 312 555 0111' });
    await crm.make('contact', { first_name: 'Ben', lifecycle_stage: 'customer' }); await crm.make('contact', { first_name: 'Cy' });
    await crm.write([{ op: 'link', a: { object: 'contact', id: a }, b: { object: 'company', id: o } }]);
    const names = async (p: object) => (await crm.read('list', { object: 'contact', ...p })).rows.map((r: any) => r.first_name);
    expect(await names({ filter: { linked: 'company', id: o } })).toEqual(['Ana']);
    expect(await names({ filter: { linked: 'company', where: { field: 'name', op: 'starts', value: 'har' } } })).toEqual(['Ana']);
    expect(await names({ filter: { or: [{ field: 'lifecycle_stage', value: 'lead' }, { and: [{ field: 'lifecycle_stage', op: 'empty' }, { field: 'created_at', op: 'today' }] }] } })).toEqual(['Ana', 'Cy']);
    expect(await names({ filter: { not: { field: 'lifecycle_stage', value: 'lead' } } })).toEqual(['Ben', 'Cy']);
    expect(await names({ q: "ana o'neil" })).toEqual(['Ana']);
    expect(await names({ q: '(312) 555-0111' })).toEqual(['Ana']);
    expect(await names({ q: '%' })).toEqual([]);
    expect(await names({ sort: [{ field: 'first_name', dir: 'desc' }], limit: 2 })).toEqual(['Cy', 'Ben']);
    expect((await crm.read('search', { q: 'harb' }))[0]).toMatchObject({ object: 'company', title: 'Harbor' });
  });

  test('filters cannot smuggle in SQL', async () => {
    await crm.make('contact', { first_name: 'A' });
    const evil = `x' or 1=1; drop table crm.contacts; --`;
    for (const filter of [{ field: 'first_name', op: 'eq', value: evil }, { field: 'first_name', op: 'contains', value: evil }])
      expect((await crm.read('list', { object: 'contact', filter })).total).toBe(0);
    for (const p of [{ filter: { field: evil, value: 1 } }, { filter: { field: 'first_name', op: evil, value: 1 } }, { filter: { linked: evil } }, { filter: { linked: 'company', id: evil } },
      { sort: [{ field: evil }] }, { object: evil }]) await expect(crm.read('list', { object: 'contact', ...p })).rejects.toThrow(/unknown_|bad_filter/);
    expect((await crm.read('list', { object: 'contact', q: evil })).total).toBe(0);
    expect((await crm.read('list', { object: 'contact' })).total).toBe(1);
  });

  test('home, board, reports and duplicates', async () => {
    const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
    await crm.make('task', { title: 'Late', due_at: at(-48) }); await crm.make('task', { title: 'Next week', due_at: at(24 * 7) });
    await crm.make('deal', { name: 'Old', amount: 100, close_date: '2020-01-01' }); await crm.make('deal', { name: 'Euro', amount: 50, currency: 'EUR' });
    await crm.make('deal', { name: 'Done', amount: 5, stage_id: 'Won' });
    const h = await crm.read('dashboard');
    expect(h.tasks.rows.map((t: any) => t.title)).toEqual(['Late']);
    expect(h).toMatchObject({ overdue: 1, attention: [{ title: 'Old', why: 'past_close_date' }], reports: { conversion: { won: 1, lost: 0, rate: 1 } } });
    const b = await crm.read('board');
    expect(b.stages[0]).toMatchObject({ name: 'New', count: 2, totals: { USD: 100, EUR: 50 } });
    await crm.make('contact', { first_name: 'A', last_name: 'B', phone: '312 555 0100' }); await crm.make('contact', { first_name: 'C', phone: '+13125550100' });
    expect(await crm.read('duplicates')).toMatchObject([{ object: 'contact', why: 'same phone' }]);
  });

  test('a time without an offset is the owner\'s own time', async () => {
    const t = await crm.make('task', { title: 'T', due_at: '2026-07-01T09:00' });
    expect(new Date((await crm.rec('task', t)).due_at).toISOString()).toBe('2026-07-01T14:00:00.000Z');
  });
});
