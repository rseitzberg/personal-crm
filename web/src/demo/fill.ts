// Puts the made-up data in: in the browser's stand-in, and in the hosted demo database (scripts/seed-demo.mjs).
import { draft, family, flows, fromBot, letters, pages, records, structure } from './data.ts';

type Json = Record<string, any>;
export type Doors = { write(ops: Json[], meta?: Json): any; read(action: string, args: Json): any; addBot(name: string): string; bot(key: string, ops: Json[], meta: Json): any };

export async function fill(crm: Doors) {
  await crm.write(structure); await crm.write(records);
  const people = (await crm.read('list', { object: 'contact' })).rows as Json[], key = crm.addBot('Scout');
  // a workflow a bot prepared; only the owner can start it
  await crm.bot(key, [draft], { reason: 'You asked me to keep in touch with people who have gone quiet.' });
  const named = (ops: Json[]) => JSON.parse(JSON.stringify(ops).replace(/"(PRIYA|ANA|BEN|MAYA|LUIS|TOM)"/g, (_, n: string) => `"${people.find((p) => p.first_name.toUpperCase() === n)!.id}"`));
  await crm.write(named(family));
  for (const { ops, meta } of fromBot) await crm.bot(key, named(ops), meta);
  await crm.write(named(letters)); await crm.write(pages);
  // a bot stuck in a loop, to show what the guard does with it
  const stuck = crm.addBot('Inbox helper'), tom = people.find((p) => p.first_name === 'Tom')!.id;
  for (let i = 0; i < 3; i++) await crm.bot(stuck, [{ op: 'log', kind: 'email', text: 'Tom asked for the autumn price list.', on: [{ object: 'contact', id: tom }] }], { reason: 'New email from Tom' });
  // a second bot that hears how calls with Priya go
  await crm.write(named([{ op: 'follow', object: 'contact', id: 'PRIYA', bot: 'Inbox helper' }]));
  // a workflow that is on
  await crm.write(flows); await crm.write([{ op: 'create', object: 'contact', values: { first_name: 'Nadia', last_name: 'Ferro', email: 'nadia@mail.example', phone: '+1 312 555 0187', lifecycle_stage: 'lead', source: 'Website' } }]);
}
