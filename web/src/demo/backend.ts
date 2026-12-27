// Made-up data in this browser tab. A reload starts over.
import type { Backend, Json } from '../api';
import { draft, flows, fromBot, letters, pages, records, structure } from './data';
import { createEngine } from './engine';

export async function demoBackend(): Promise<Backend> {
  const crm = createEngine('00000000-0000-4000-8000-000000000001');
  crm.call('write', { ops: structure }); crm.call('write', { ops: records });
  const people = crm.call('read', { action: 'list', args: { object: 'contact' } }).rows as Json[];
  const { key } = crm.call('manage', { action: 'add_bot', args: { name: 'Scout' } });
  // a workflow a bot prepared; only the owner can start it
  crm.bot(key, [draft], { reason: 'You asked me to keep in touch with people who have gone quiet.' });
  const named = (ops: Json[]) => JSON.parse(JSON.stringify(ops).replace(/"(PRIYA|ANA|BEN|MAYA|LUIS)"/g, (_, n: string) => `"${people.find((p) => p.first_name.toUpperCase() === n)!.id}"`));
  for (const { ops, meta } of fromBot) crm.bot(key, named(ops), meta);
  crm.call('write', { ops: named(letters) }); crm.call('write', { ops: pages });
  // a bot stuck in a loop, to show what the guard does with it
  const stuck = crm.call('manage', { action: 'add_bot', args: { name: 'Inbox helper' } }).key as string, tom = people.find((p) => p.first_name === 'Tom')!.id;
  for (let i = 0; i < 3; i++) crm.bot(stuck, [{ op: 'log', kind: 'email', text: 'Tom asked for the autumn price list.', on: [{ object: 'contact', id: tom }] }], { reason: 'New email from Tom' });
  // a workflow that is on
  crm.call('write', { ops: flows }); crm.call('write', { ops: [{ op: 'create', object: 'contact', values: { first_name: 'Nadia', last_name: 'Ferro', email: 'nadia@mail.example', phone: '+1 312 555 0187', lifecycle_stage: 'lead', source: 'Website' } }] });
  return { demo: true, session: async () => ({ state: 'in' }), rpc: async (fn, args) => crm.call(fn, args) };
}
