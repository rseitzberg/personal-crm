// The real database engine, running in this browser tab on made-up data. A reload starts over.
import { PGlite } from '@electric-sql/pglite';
import type { Backend, Json } from '../api';
import startFiles from 'virtual:pglite-start-files';
import { fromBot, records, structure } from './data';
import stub from './stub.sql?raw';

const files = import.meta.glob('../../../supabase/migrations/*.sql', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const OWNER = '00000000-0000-4000-8000-000000000001';

export async function demoBackend(): Promise<Backend> {
  const pg = await openDatabase();
  await pg.exec(stub);
  for (const f of Object.keys(files).sort()) await pg.exec(files[f]);
  await pg.query('insert into crm.owners (user_id, name) values ($1, $2)', [OWNER, 'You']);

  const run = (role: string, claims: Json, sql: string, args: unknown[]) => pg.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    await tx.exec(`set local role ${role}`);
    return (await tx.query<{ r: any }>(sql, args)).rows[0].r;
  });
  const j = (v: unknown) => (v == null ? null : JSON.stringify(v));
  const rpc: Backend['rpc'] = (fn, a) => {
    const [sql, args] = {
      read: ['select crm_api.read($1, $2::jsonb) r', [a.action, j(a.args)]],
      manage: ['select crm_api.manage($1, $2::jsonb) r', [a.action, j(a.args)]],
      write: ['select crm_api.write($1::jsonb, $2::jsonb) r', [j(a.ops), j(a.meta)]],
      decide: ['select crm_api.decide($1, $2, $3, $4::jsonb) r', [a.id, a.approve, a.note, j(a.ops)]],
      undo: ['select crm_api.undo($1) r', [a.id]],
    }[fn] as [string, unknown[]];
    return run('authenticated', { sub: OWNER, aal: 'aal2' }, sql, args);
  };

  await rpc('write', { ops: structure, meta: {} });
  await rpc('write', { ops: records, meta: {} });
  const people = (await rpc('read', { action: 'list', args: { object: 'contact' } })).rows as Json[];
  const { key } = await rpc('manage', { action: 'add_bot', args: { name: 'Scout' } });
  for (const { ops, meta } of fromBot) {
    const text = JSON.stringify({ ops, ...meta }).replace(/"(PRIYA|ANA|BEN)"/g, (_, n: string) => `"${people.find((p) => p.first_name.toUpperCase() === n)!.id}"`);
    await run('anon', {}, `select crm_api.bot($1, 'submit', $2::jsonb) r`, [key, text]);
  }
  return { demo: true, session: async () => ({ state: 'in' }), rpc };
}

async function openDatabase() {
  const packed = Uint8Array.from(atob(startFiles), (c) => c.charCodeAt(0));
  const fsBundle = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).blob();
  return PGlite.create({ fsBundle });
}
