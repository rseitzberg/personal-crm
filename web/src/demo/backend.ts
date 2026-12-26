// Made-up data in this browser tab. A reload starts over.
import type { Backend, Json } from '../api';
import { fromBot, records, structure } from './data';
import { createEngine } from './engine';

export async function demoBackend(): Promise<Backend> {
  const crm = createEngine('00000000-0000-4000-8000-000000000001');
  crm.call('write', { ops: structure }); crm.call('write', { ops: records });
  const people = crm.call('read', { action: 'list', args: { object: 'contact' } }).rows as Json[];
  const { key } = crm.call('manage', { action: 'add_bot', args: { name: 'Scout' } });
  for (const { ops, meta } of fromBot)
    crm.bot(key, JSON.parse(JSON.stringify(ops).replace(/"(PRIYA|ANA|BEN)"/g, (_, n: string) => `"${people.find((p) => p.first_name.toUpperCase() === n)!.id}"`)), meta);
  return { demo: true, session: async () => ({ state: 'in' }), rpc: async (fn, args) => crm.call(fn, args) };
}
