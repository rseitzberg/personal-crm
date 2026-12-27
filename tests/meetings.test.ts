import { beforeEach, expect, test } from 'vitest';
import { freshCrm } from './db';

let crm: Awaited<ReturnType<typeof freshCrm>>, page: string;
const every = [1, 2, 3, 4, 5, 6, 7].map((day) => ({ day, from: '09:00', to: '11:00' }));
const book = (slug: string, action: string, args: object = {}) => crm.as('anon', {}, 'select crm_api.book($1, $2, $3) r', [slug, action, args]);
const free = async () => (await crm.read('free_times', { id: page })) as string[];
beforeEach(async () => {
  crm = await freshCrm();
  page = (await crm.write([{ op: 'create_booking_page', name: 'Intro call', slug: 'intro', hours: every, notice_hours: 0, days_ahead: 5, place: 'https://meet.example/x' }])).results[0].id;
}, 60_000);
const sam = { name: 'Rae  de Wit', email: 'Rae@x.example', phone: '312 555 0101', note: 'About the roof' };

test('free times keep to the hours, the time zone, the notice and what is planned', async () => {
  const all = await free(); expect(all.length).toBeGreaterThanOrEqual(20); expect(all.length).toBeLessThanOrEqual(24);
  const clock = (s: string) => new Date(s).toLocaleTimeString('en-GB', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit' }); expect([...new Set(all.map(clock))].sort()).toEqual(['09:00', '09:30', '10:00', '10:30']);
  const t = all.at(-3)!; await crm.make('task', { title: 'Lunch', task_type: 'meeting', due_at: t, minutes: 30 }); expect(await free()).toEqual(all.filter((x) => x !== t));
  await crm.write([{ op: 'update_booking_page', id: page, gap: 10 }]); expect(await free()).toHaveLength(all.length - 3);
  await crm.write([{ op: 'update_booking_page', id: page, gap: 0, notice_hours: 72 }]); expect((await free()).every((x) => +new Date(x) > Date.now() + 71 * 36e5)).toBe(true);
  for (const bad of [{ hours: [] }, { hours: [{ day: 8, from: '09:00', to: '10:00' }] }, { hours: [{ day: 1, from: '10:00', to: '09:00' }] }, { minutes: 0 }, { slug: 'a b' }, { nope: 1 }]) await expect(crm.write([{ op: 'update_booking_page', id: page, ...bad }])).rejects.toThrow(/bad_value|unknown_field/);
  await expect(crm.write([{ op: 'create_booking_page', name: 'x', slug: 'INTRO', hours: every }])).rejects.toThrow('taken');
});

test('the public sees nothing until the owner opens it, then books once per time', async () => {
  await expect(book('intro', 'page')).rejects.toThrow('closed'); await crm.write([{ op: 'open_booking_page', id: page }]);
  const p = await book('intro', 'page'); expect(p).toMatchObject({ name: 'Intro call', minutes: 30 }); expect(JSON.stringify(p)).not.toContain('meet.example');
  const at = p.times.at(-1), ok = await book('intro', 'book', { ...sam, at }); expect(ok).toMatchObject({ ok: true, place: 'https://meet.example/x' });
  const [t] = (await crm.read('list', { object: 'task' })).rows; expect(t).toMatchObject({ title: 'Intro call with Rae de Wit', task_type: 'meeting', minutes: 30, place: 'https://meet.example/x', source_agent: 'Booking page: Intro call', description: 'Booked by Rae de Wit\nrae@x.example\n312 555 0101\nAbout the roof' });
  expect(await crm.rec('contact', t.contact_id)).toMatchObject({ first_name: 'Rae', last_name: 'de Wit', email: 'rae@x.example', source: 'Booking page' });
  await expect(book('intro', 'book', { ...sam, at })).rejects.toThrow('taken'); expect((await book('intro', 'page')).times).not.toContain(at);
  // someone already here is matched, and a stranger changes nothing about them
  await book('intro', 'book', { name: 'Somebody Else', email: 'rae@x.example', phone: '999', at: p.times.at(-2) }); expect((await crm.read('list', { object: 'contact' })).total).toBe(1); expect((await crm.rec('contact', t.contact_id))).toMatchObject({ first_name: 'Rae', phone: '312 555 0101' });
  await book('intro', 'book', { ...sam, at: p.times.at(-3) }); await expect(book('intro', 'book', { ...sam, at: p.times.at(-4) })).rejects.toThrow('busy');
  for (const bad of [{ name: '' }, { name: '$who' }, { email: 'x' }, { phone: '<b>' }, { note: 'x'.repeat(1001) }]) await expect(book('intro', 'book', { ...sam, email: 'new@x.example', at: p.times.at(-4), ...bad })).rejects.toThrow('bad_value');
  await expect(book('intro', 'book', { ...sam, at: '2020-01-01T10:00:00Z' })).rejects.toThrow('taken'); await expect(book('intro', 'book', { ...sam, at: 'soon' })).rejects.toThrow('internal'); await expect(book('intro', 'delete')).rejects.toThrow('unknown_action');
  expect((await crm.read('booking_pages'))[0]).toMatchObject({ state: 'open', booked: 3 });
  await crm.write([{ op: 'close_booking_page', id: page }]); await expect(book('intro', 'page')).rejects.toThrow('closed');
});

test('at most 20 bookings an hour', async () => {
  await crm.write([{ op: 'update_booking_page', id: page, minutes: 5 }, { op: 'open_booking_page', id: page }]); const { times } = await book('intro', 'page');
  for (let i = 0; i < 20; i++) await book('intro', 'book', { ...sam, email: `p${i}@x.example`, at: times[times.length - 1 - i] });
  await expect(book('intro', 'book', { ...sam, email: 'last@x.example', at: times[0] })).rejects.toThrow('busy');
});

test('a bot can prepare a page but not open it, nor change an open one', async () => {
  const key = (await crm.manage('add_bot', { name: 'Scout' })).key, say = (ops: object[]) => crm.bot(key, 'submit', { reason: 'x', ops });
  expect((await say([{ op: 'update_booking_page', id: page, minutes: 15 }])).status).toBe('approved');
  const ask = await say([{ op: 'open_booking_page', id: page }]); expect(ask).toMatchObject({ status: 'pending', waits_for: ['public'] }); await expect(say([{ op: 'update_booking_page', id: 'intro', place: 'https://evil.example' }])).rejects.toThrow('locked');
  await crm.decide(ask.review_id, true); await expect(say([{ op: 'update_booking_page', id: page, place: 'https://evil.example' }])).rejects.toThrow('locked'); expect((await crm.bot(key, 'free_times', { id: 'intro' })).length).toBeGreaterThan(20);
  await expect(crm.as('anon', {}, "select crm.book('intro', 'page', '{}') r")).rejects.toThrow('permission denied');
});
