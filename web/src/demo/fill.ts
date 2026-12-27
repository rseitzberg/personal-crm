// Puts the made-up data in: in the browser's stand-in, and in the hosted demo database (scripts/seed-demo.mjs).
import { draft, flows, fromBot, letters, pages, records, structure } from './data.ts';

type Json = Record<string, any>;
export type Doors = { write(ops: Json[], meta?: Json): any; read(action: string, args: Json): any; addBot(name: string): string; bot(key: string, ops: Json[], meta: Json): any };

export async function fill(crm: Doors) {
  await crm.write(structure); await crm.write(records);
  const people = (await crm.read('list', { object: 'contact' })).rows as Json[], key = crm.addBot('Scout');
  const id = (n: string) => people.find((p) => p.first_name === n)!.id, soon = new Date(Date.now() + 4 * 864e5).toISOString().slice(4, 10);
  await crm.write([{ op: 'update', object: 'contact', id: id('Ana'), values: { birthday: `1984${soon}` } }, { op: 'update', object: 'contact', id: id('Ben'), values: { keep_in_touch_days: 14 } }, { op: 'log', kind: 'call', text: 'Caught up. He is thinking about a second location.', on: [{ object: 'contact', id: id('Ben') }], at: new Date(Date.now() - 20 * 864e5).toISOString() }, { op: 'relate', contact: id('Maya'), other: id('Luis'), what: 'Neighbor' }]);
  // a workflow a bot prepared; only the owner can start it
  await crm.bot(key, [draft], { reason: 'You asked me to keep in touch with people who have gone quiet.' });
  const named = (ops: Json[]) => JSON.parse(JSON.stringify(ops).replace(/"(PRIYA|ANA|BEN|MAYA|LUIS)"/g, (_, n: string) => `"${people.find((p) => p.first_name.toUpperCase() === n)!.id}"`));
  for (const { ops, meta } of fromBot) await crm.bot(key, named(ops), meta);
  await crm.write(named(letters)); await crm.write(pages);
  // a bot stuck in a loop, to show what the guard does with it
  const stuck = crm.addBot('Inbox helper'), tom = people.find((p) => p.first_name === 'Tom')!.id;
  for (let i = 0; i < 3; i++) await crm.bot(stuck, [{ op: 'log', kind: 'email', text: 'Tom asked for the autumn price list.', on: [{ object: 'contact', id: tom }] }], { reason: 'New email from Tom' });
  // a workflow that is on
  await crm.write(flows); await crm.write([{ op: 'create', object: 'contact', values: { first_name: 'Nadia', last_name: 'Ferro', email: 'nadia@mail.example', phone: '+1 312 555 0187', lifecycle_stage: 'lead', source: 'Website' } }]);
}
