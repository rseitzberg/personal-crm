// Made-up data in this browser tab. A reload starts over.
import type { Backend } from '../api';
import { createEngine } from './engine';
import { fill } from './fill';

export async function demoBackend(): Promise<Backend> {
  const crm = createEngine('00000000-0000-4000-8000-000000000001');
  await fill({ write: (ops, meta) => crm.call('write', { ops, meta }), read: (action, args) => crm.call('read', { action, args }), addBot: (name) => crm.call('manage', { action: 'add_bot', args: { name } }).key, bot: (key, ops, meta) => crm.bot(key, ops as any, meta as any) });
  // two made-up numbers, so that a call can say which one it is made from
  crm.call('manage', { action: 'set', args: { key: 'call_numbers', value: [{ name: 'My iPhone', number: '+1 312 555 0150' }, { name: 'Sales line', number: '+1 312 555 0151' }] } });
  return { demo: true, session: async () => ({ state: 'in' }), rpc: async (fn, args) => crm.call(fn, args) };
}
