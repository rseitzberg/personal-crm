import { beforeEach, describe, expect, test } from 'vitest';
import { freshCrm } from './db';

let crm: Awaited<ReturnType<typeof freshCrm>>, key: string, id: string;
beforeEach(async () => { crm = await freshCrm(); ({ key, id } = await crm.manage('add_bot', { name: 'Scout' })); }, 60_000);
const send = (ops: object[], more: object = {}) => crm.bot(key, 'submit', { ops, reason: 'x', ...more });
const add = (first_name: string, more: object = {}) => ({ op: 'create', object: 'contact', values: { first_name, ...more } });
const note = (text: string, to: string) => ({ op: 'log', text, on: [{ object: 'contact', id: to }] });
const stopped = async () => (await crm.read('news')).stopped;

describe('the guard', () => {
  test('the same change three times: the third waits, the bot stops, and the owner lets it go on', async () => {
    const c = await crm.make('contact', { first_name: 'Ada' });
    for (let i = 0; i < 2; i++) expect((await send([note('Called', c)])).status).toBe('approved');
    const third = await send([note('Called', c)]);
    expect(third).toMatchObject({ status: 'pending', waits_for: ['loop'], held_because: expect.stringContaining('same change 3 times') });
    expect((await crm.read('timeline', { object: 'contact', id: c, kinds: ['note'] })).items).toHaveLength(2);
    await expect(send([add('Bo')])).rejects.toThrow(/^paused: .*same change 3 times/);
    expect((await crm.bot(key, 'list', { object: 'contact' })).total).toBe(1); // it can still read
    expect(await stopped()).toMatchObject([{ name: 'Scout', why: expect.stringContaining('3 times'), change: third.review_id }]);
    await crm.manage('resume_bot', { id }); expect(await stopped()).toEqual([]);
    expect((await send([note('Called', c)])).status).toBe('approved'); // counts from the start again
  });

  test('nearly the same record in change after change', async () => {
    for (let i = 1; i < 4; i++) expect((await send([add('Lead', { last_name: `#${i}`, email: `l${i}@x.example` })])).status).toBe('approved');
    expect(await send([add('Lead', { last_name: '#4' })])).toMatchObject({ status: 'pending', held_because: expect.stringContaining('Lead #4') });
    expect(await stopped()).toHaveLength(1);
  });

  test('ordinary work is left alone', async () => {
    const ids = await Promise.all(['Ada', 'Bo', 'Cy', 'Di', 'Ed', 'Flo'].map((n) => crm.make('contact', { first_name: n })));
    for (const c of ids) { // the same call and note for six different people
      expect((await send([{ op: 'create', object: 'task', values: { title: 'Call about the renewal', contact_id: c } }])).status).toBe('approved');
      expect((await send([note('Holiday card sent', c)])).status).toBe('approved');
    }
    // one deliberate batch of similar things, and a note that only mentions an error
    expect((await send([1, 2, 3, 4, 5, 6].map((n) => ({ op: 'create', object: 'company', values: { name: `Unit ${n}` } })))).status).toBe('approved');
    expect((await send([note('They get error 404 on our website, and the test on Monday failed.', ids[0])])).status).toBe('approved');
    expect((await send([add('Nan', { last_name: 'Error' + 'son' })])).status).toBe('pending'); // "Nan" alone looks like a placeholder: it waits
    expect(await stopped()).toEqual([]);
  });

  test('error messages and placeholders wait, and the third stops the bot', async () => {
    expect(await send([add('undefined')])).toMatchObject({ status: 'pending', waits_for: ['looks_wrong'] });
    expect((await send([{ op: 'create', object: 'company', values: { name: '502 Bad Gateway' } }])).status).toBe('pending'); expect(await stopped()).toEqual([]);
    const c = await crm.make('contact', { first_name: 'Ada' });
    expect(await send([note('Traceback (most recent call last): x', c)])).toMatchObject({ status: 'pending', waits_for: ['loop'], held_because: expect.stringContaining('third one') });
    expect(await stopped()).toHaveLength(1);
  });

  test('one record changed again and again, and failing over and over', async () => {
    const c = await crm.make('contact', { first_name: 'Ada' });
    for (let i = 0; i < 9; i++) expect((await send([{ op: 'update', object: 'contact', id: c, values: { job_title: `v${i}` } }])).status).toBe('approved');
    expect((await send([{ op: 'update', object: 'contact', id: c, values: { job_title: 'last' } }])).held_because).toContain('changed "Ada" 10 times');
    await crm.manage('resume_bot', { id });
    for (let i = 0; i < 20; i++) await expect(send([{ op: 'update', object: 'contact', id: c, values: { nope: i } }])).rejects.toThrow('unknown_field');
    expect(await stopped()).toMatchObject([{ why: expect.stringMatching(/20 of its requests failed.*unknown_field/) }]);
  });
});

describe('news and sending back', () => {
  test('what a bot saved is listed until seen, undone or sent back', async () => {
    const a = await send([{ ...add('Ada'), ref: 'c' }, note('From the fair', '$c')]), b = await send([add('Bo')]), c = await send([add('Cy')]);
    await crm.write([add('Mine')]); await send([{ op: 'archive', object: 'contact', id: b.results[0].id }]); // the owner's own, and one that waits, are not news
    const news = await crm.read('news');
    expect(news.total).toBe(3); expect(news.items.map((x: any) => x.told[0])).toMatchObject([{ title: 'Cy', did: 'added' }, { title: 'Bo' }, { title: 'Ada' }]);
    expect(news.items[2]).toMatchObject({ count: 2, told: [{ object: 'contact' }, { did: 'note', text: 'From the fair', title: 'Ada' }] });
    await crm.manage('seen', { id: c.review_id }); await crm.undo(b.review_id); await crm.manage('send_back', { id: a.review_id, text: 'Her last name is Lane' });
    expect((await crm.read('news')).total).toBe(0);

    expect((await crm.bot(key, 'dashboard')).suggestions_waiting).toBe(1);
    const [f] = await crm.bot(key, 'feedback'); expect(f).toMatchObject({ review_id: a.review_id, suggestion: 'Her last name is Lane', you_did: [{ title: 'Ada' }, {}] });
    const fix = await send([{ op: 'update', object: 'contact', id: a.results[0].id, values: { last_name: 'Lane' } }], { answers: a.review_id });
    expect(await crm.bot(key, 'feedback')).toEqual([]); expect(await crm.read('change', { id: a.review_id })).toMatchObject({ feedback: 'Her last name is Lane', answered_by: fix.review_id });
    expect((await crm.read('news')).items).toMatchObject([{ answers: a.review_id }]);
    await crm.manage('send_back', { id: c.review_id, text: 'Who is this?' }); await crm.bot(key, 'feedback', { review_id: c.review_id, reply: 'From the fair list' });
    expect((await crm.read('change', { id: c.review_id })).feedback_reply).toBe('From the fair list');
    await crm.manage('seen', { up_to: news.items[0].seq + 100 }); expect((await crm.read('news')).total).toBe(0);
  });

  test('a bot sees only what was sent back to it, and cannot let itself go on', async () => {
    const other = (await crm.manage('add_bot', { name: 'Other' })).key, a = await send([add('Ada')]);
    await crm.manage('send_back', { id: a.review_id, text: 'No' });
    expect(await crm.bot(other, 'feedback')).toEqual([]); await expect(crm.bot(other, 'feedback', { review_id: a.review_id, reply: 'x' })).rejects.toThrow('not_found');
    await expect(crm.bot(other, 'submit', { ops: [add('Zed')], answers: a.review_id })).rejects.toThrow('not_found');
    for (const act of ['resume_bot', 'news', 'seen', 'send_back']) await expect(crm.bot(key, act, { id })).rejects.toThrow('unknown_action');
    await expect(crm.manage('send_back', { id: (await crm.write([add('Mine')])).review_id, text: 'x' })).rejects.toThrow('did not come from a bot');
  });
});
