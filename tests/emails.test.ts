import { beforeEach, expect, test } from 'vitest';
import { freshCrm } from './db';

let crm: Awaited<ReturnType<typeof freshCrm>>, ada: string, bo: string, cy: string, seg: string;
beforeEach(async () => {
  crm = await freshCrm();
  ada = await crm.make('contact', { first_name: 'Ada', email: 'ada@x.example' }); bo = await crm.make('contact', { first_name: 'Bo', email: 'bo@x.example', no_group_email: true }); cy = await crm.make('contact', { first_name: 'Cy' });
  await crm.make('contact', { first_name: 'Ada again', email: 'ada@x.example' });
  seg = (await crm.write([{ op: 'create_segment', name: 'All', filter: { field: 'first_name', op: 'not_empty' } }])).results[0].id;
}, 60_000);
const draft = async (v: object) => (await crm.write([{ op: 'create_email', subject: 'Hi {{first_name}}', body: 'See you at {{company.name|the office}}', ...v }])).results[0].id as string;
const see = async (id: string) => (await crm.read('emails', { id }))[0];
const sent = async (id: string) => (await crm.read('timeline', { object: 'contact', id, kinds: ['email'] })).items;

test('templates: made, used, changed, and checked', async () => {
  const t = (await crm.write([{ op: 'create_template', name: 'Hello', subject: 'Hi {{first_name|there}}', body: 'One' }])).results[0].id;
  const e = (await crm.write([{ op: 'create_email', template: 'hello', to: [ada], body: 'Two' }])).results[0].id;
  expect(await see(e)).toMatchObject({ subject: 'Hi {{first_name|there}}', body: 'Two', state: 'draft', to: [{ title: 'Ada' }] });
  await crm.write([{ op: 'update_template', id: t, body: 'Three' }]); expect((await crm.read('templates'))[0].body).toBe('Three'); expect((await see(e)).body).toBe('Two');
  for (const [bad, why] of [[{ op: 'create_template', name: 'hello' }, 'taken'], [{ op: 'create_template', name: 'x', body: '{{nope}}' }, 'bad_text'], [{ op: 'create_email', subject: 'a\nb' }, 'one line'], [{ op: 'create_email', reply_to: 'me' }, 'reply_to'], [{ op: 'create_email', template: 'none' }, 'not_found']] as const)
    await expect(crm.write([bad])).rejects.toThrow(why);
  await crm.write([{ op: 'archive_template', id: t }]); expect(await crm.read('templates')).toEqual([]);
});

test('the preview says who gets it, what they read, and who does not', async () => {
  const id = await draft({ segments: ['All'] }), p = await crm.read('email_preview', { id });
  expect(p).toMatchObject({ total: 1, left_out_total: 3, people: [{ title: 'Ada', address: 'ada@x.example', subject: 'Hi Ada', body: 'See you at the office' }] });
  expect(Object.fromEntries(p.left_out.map((x: any) => [x.title, x.why]))).toEqual({ 'Ada again': 'same_address', Bo: 'opted_out', Cy: 'no_address' });
  // "no group emails" does not stop an email to that one person
  expect(await crm.read('email_preview', { subject: 'x', body: 'y', to: [bo] })).toMatchObject({ total: 1, left_out: [] }); expect((await crm.read('email_preview', { subject: 'x', body: 'y', to: [bo, ada] })).total).toBe(1);
  await expect(crm.write([{ op: 'archive_segment', id: seg }])).rejects.toThrow('in_use');
  // a draft follows someone who was merged into another record
  const one = await draft({ to: [cy] }); await crm.write([{ op: 'merge', object: 'contact', keep: bo, lose: cy }]); expect((await crm.read('email_preview', { id: one })).people[0].title).toBe('Bo');
});

test('approving fixes who and what; each one sent goes on the timeline; undo works until then', async () => {
  const id = await draft({ to: [ada, bo], segments: [] });
  await crm.write([{ op: 'update', object: 'contact', id: bo, values: { no_group_email: false } }]);
  const ok = await crm.write([{ op: 'approve_email', id }]); expect(ok.results[0]).toMatchObject({ state: 'ready', people: 2 });
  await crm.write([{ op: 'update', object: 'contact', id: ada, values: { first_name: 'Adele' } }]);
  expect((await see(id)).people.map((x: any) => x.subject).sort()).toEqual(['Hi Ada', 'Hi Bo']);
  await expect(crm.write([{ op: 'update_email', id, body: 'x' }])).rejects.toThrow('locked'); await expect(crm.write([{ op: 'approve_email', id }])).rejects.toThrow('already_decided');
  await crm.undo(ok.review_id); expect(await see(id)).toMatchObject({ state: 'draft', people: [] });
  const again = await crm.write([{ op: 'approve_email', id }]), one = await crm.write([{ op: 'mark_sent', id, contact: ada }]);
  expect(await sent(ada)).toMatchObject([{ title: 'Hi Adele', body: 'See you at the office', data: { direction: 'out' } }]);
  await expect(crm.write([{ op: 'mark_sent', id, contact: ada }])).rejects.toThrow('not_found'); await expect(crm.undo(again.review_id)).rejects.toThrow('changed_since');
  await crm.write([{ op: 'mark_sent', id, contact: bo, skip: true }]); expect(await sent(bo)).toEqual([]); expect((await see(id)).counts).toEqual({ waiting: 0, sent: 1, skipped: 1 });
  await crm.undo(one.review_id); expect(await sent(ada)).toEqual([]); expect((await see(id)).counts.waiting).toBe(1);
  await expect(crm.write([{ op: 'approve_email', id: await draft({ to: [cy] }) }])).rejects.toThrow('nobody'); await expect(crm.write([{ op: 'approve_email', id: await draft({ to: [ada], body: ' ' }) }])).rejects.toThrow('needs');
});

test('a bot writes drafts, but approving always waits, and the draft stays as it was asked', async () => {
  const key = (await crm.manage('add_bot', { name: 'Scout' })).key, say = (ops: object[]) => crm.bot(key, 'submit', { reason: 'x', ops });
  const made = await say([{ op: 'create_email', subject: 'Hi', body: 'Hello', to: [ada] }]); expect(made.status).toBe('approved'); const id = made.results[0].id;
  const ask = await say([{ op: 'approve_email', id }]); expect(ask).toMatchObject({ status: 'pending', waits_for: ['send'] });
  await expect(say([{ op: 'update_email', id, body: 'Something else' }])).rejects.toThrow('locked');
  await crm.decide(ask.review_id, true); expect(await see(id)).toMatchObject({ state: 'ready', created_by: 'Scout' });
  const both = await say([{ op: 'create_email', ref: 'e', subject: 'Hi', body: 'Hello', to: [bo] }, { op: 'approve_email', id: '$e' }]); expect(both.status).toBe('pending'); expect((await crm.decide(both.review_id, true)).status).toBe('approved');
});
