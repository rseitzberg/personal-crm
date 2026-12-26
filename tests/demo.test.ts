import { expect, test } from 'vitest';
import { freshCrm } from './db';
import { fromBot, records, structure } from '../web/src/demo/data';

test('the made-up data loads', async () => {
  const crm = await freshCrm();
  await crm.write(structure);
  const r = await crm.write(records);
  expect(r.status).toBe('approved');
  expect((await crm.read('dashboard')).counts).toEqual({ contacts: 7, companies: 4 });
  expect(fromBot).toHaveLength(3);
}, 60_000);
