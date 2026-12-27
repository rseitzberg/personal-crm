import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';

export const OWNER = '00000000-0000-4000-8000-000000000001';
export const SESSION = '00000000-0000-4000-8000-0000000000aa';
const dir = new URL('../supabase/migrations/', import.meta.url);

// Built once, then copied for every test.
let base: Promise<PGlite> | undefined;
async function build() {
  const pg = new PGlite();
  await pg.exec(readFileSync(new URL('./supabase-stub.sql', import.meta.url), 'utf8'));
  await pg.exec(readFileSync(new URL('../roles.sql', dir), 'utf8'));
  await pg.exec('set role crm_migrator');
  for (const f of readdirSync(dir).sort()) await pg.exec(readFileSync(new URL(f, dir), 'utf8'));
  await pg.query('insert into crm.owners (user_id, name) values ($1, $2)', [OWNER, 'Sam']);
  // the owner, signed in with a key
  await pg.query('update crm.owners set keys_on_at = now()');
  await pg.query('insert into crm.key_sessions (session_id, user_id) values ($1, $2)', [SESSION, OWNER]);
  await pg.exec('reset role');
  return pg;
}

/** A fresh CRM in memory, with ways to call it as each kind of caller. */
export async function freshCrm() {
  const pg = (await (await (base ??= build())).clone()) as PGlite;

  const as = async (role: string, claims: object, sql: string, args: unknown[] = []) =>
    pg.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
      await tx.exec(`set local role ${role}`);
      return (await tx.query<{ r: any }>(sql, args)).rows[0]?.r;
    });
  const me = { sub: OWNER, session_id: SESSION };
  const read = (action: string, args: object = {}, claims: object = me) => as('authenticated', claims, 'select crm_api.read($1, $2) r', [action, args]);
  const write = (ops: object[], meta: object = {}) => as('authenticated', me, 'select crm_api.write($1, $2) r', [JSON.stringify(ops), meta]);
  const undo = (id: string) => as('authenticated', me, 'select crm_api.undo($1) r', [id]);
  const decide = (id: string, ok: boolean, ops: object[] | null = null) =>
    as('authenticated', me, 'select crm_api.decide($1, $2, null, $3) r', [id, ok, ops && JSON.stringify(ops)]);
  const manage = (action: string, args: object = {}) => as('authenticated', me, 'select crm_api.manage($1, $2) r', [action, args]);
  const bot = async (key: string, action: string, args: object = {}) => { const r = await as('anon', {}, 'select crm_api.bot($1, $2, $3) r', [key, action, args]); if (r?.error) throw new Error(r.error); return r; };
  /** Creates one record and returns its id. */
  const make = async (object: string, values: object) => (await write([{ op: 'create', object, values }])).results[0].id as string;
  const rec = async (object: string, id: string) => (await read('record', { object, id })).record;
  return { pg, as, me, read, write, undo, decide, manage, bot, make, rec };
}
