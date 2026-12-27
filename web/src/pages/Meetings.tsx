import { X } from 'lucide-react';
import { useState } from 'react';
import type { Json, Op } from '../api';
import { useRead } from '../lib';
import { CreatePanel, Empty, FieldRow, Panel, Problem, useApp } from '../ui';
import { TaskRow } from './Tasks';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const planned = (more: Json) => ({ and: [{ field: 'task_type', value: 'meeting' }, { field: 'status', op: 'neq', value: 'completed' }, more] });
export const pageUrl = (slug: string) => `${location.href.split('#')[0]}#/book/${slug}`;
const Tabs = ({ at }: { at: string }) => <div className="tabs">{[['meetings', 'Planned'], ['meetings/pages', 'Booking pages']].map(([h, n]) => <a key={h} className="button" href={`#/${h}`} aria-current={at === h ? 'page' : undefined}>{n}</a>)}</div>;

export function Meetings({ tab }: { tab?: string }) {
  if (tab === 'pages') return <BookingPages />;
  return <Planned />;
}

function Planned() {
  const [adding, setAdding] = useState(false), sort = [{ field: 'due_at' }];
  const { data: next, error } = useRead('list', { object: 'task', filter: planned({ field: 'due_at', op: 'future' }), sort, limit: 50 }), { data: past } = useRead('list', { object: 'task', filter: planned({ field: 'due_at', op: 'past' }), sort, limit: 50 });
  return (
    <>
      <header className="page"><h1>Meetings</h1><button className="main" onClick={() => setAdding(true)}>New meeting</button></header>
      <Tabs at="meetings" /><Problem text={error} />
      {!!past?.total && <section><h2>How did these go?</h2><ul className="tasks">{past.rows.map((t: Json) => <TaskRow key={t.id} t={t} />)}</ul></section>}
      <section><h2>Coming up</h2><ul className="tasks">{next?.rows.map((t: Json) => <TaskRow key={t.id} t={t} />)}</ul>{next && !next.total && <Empty>Nothing planned.</Empty>}</section>
      {adding && <CreatePanel object="task" start={{ task_type: 'meeting', minutes: 30 }} onClose={() => setAdding(false)} />}
    </>
  );
}

function BookingPages() {
  const { data, error } = useRead<Json[]>('booking_pages'), { save, attempt } = useApp(), [edit, setEdit] = useState<Json | null>(null);
  return (
    <>
      <header className="page"><h1>Booking pages</h1><button className="main" onClick={() => setEdit({})}>New booking page</button></header>
      <Tabs at="meetings/pages" />
      <p>People you give the address to can pick a free time. You see it here, and they are added to your contacts if they are new. Only you can open a page.</p>
      <Problem text={error} />
      <ul className="changes">{data?.map((b) => (
        <li key={b.id} className="change"><p><b>{b.name}</b><span className="tag">{b.state === 'open' ? 'Open to the public' : 'Closed'}</span></p>
          <p><small>{b.minutes} minutes, {b.booked} booked. <a href={pageUrl(b.slug)} target={import.meta.env.VITE_DEMO ? undefined : '_blank'} rel="noreferrer">{pageUrl(b.slug).replace(/^https?:\/\//, '')}</a></small></p>
          <div className="actions">{b.state === 'open' ? <button onClick={() => void save([{ op: 'close_booking_page', id: b.id }], 'Closed. Nobody can book here now.')}>Close</button> : <button className="main" onClick={() => void save([{ op: 'open_booking_page', id: b.id }], 'Open. Anyone with the address can book.')}>Open to the public</button>}
            <button onClick={() => void attempt(navigator.clipboard.writeText(pageUrl(b.slug)), 'Copied')}>Copy address</button><button aria-label={`Edit ${b.name}`} onClick={() => setEdit(b)}>Edit</button><button aria-label={`Archive ${b.name}`} onClick={() => void save([{ op: 'archive_booking_page', id: b.id }], 'Archived')}>Archive</button></div></li>))}</ul>
      {data && !data.length && <Empty>No booking pages yet.</Empty>}
      {edit && <PagePanel start={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function PagePanel({ start, onClose }: { start: Json; onClose: () => void }) {
  const { save, schema } = useApp(), [v, set] = useState<Json>({ name: '', slug: '', minutes: 30, notice_hours: 4, days_ahead: 30, gap: 0, place: '', intro: '', hours: [1, 2, 3, 4, 5].map((day) => ({ day, from: '09:00', to: '17:00' })), ...start });
  const put = (k: string, x: any) => set({ ...v, [k]: x }), hours = v.hours as Json[], hour = (i: number, x: Json) => put('hours', hours.map((h, j) => (j === i ? { ...h, ...x } : h)));
  const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 49);
  const num = (k: string, label: string, min: number, max: number) => <FieldRow field={{ label }}>{(i) => <input id={i} type="number" required min={min} max={max} value={v[k]} onChange={(e) => put(k, e.target.value === '' ? '' : Number(e.target.value))} />}</FieldRow>;
  return (
    <Panel title={start.id ? start.name : 'New booking page'} onClose={onClose} wide>
      <form onSubmit={async (e) => {
        e.preventDefault(); const what = Object.fromEntries(['name', 'slug', 'minutes', 'hours', 'notice_hours', 'days_ahead', 'gap', 'place', 'intro'].map((k) => [k, v[k] === '' ? null : v[k]]));
        if (await save([start.id ? { op: 'update_booking_page', id: start.id, ...what } : { op: 'create_booking_page', ...what }] as Op[], start.id ? 'Saved' : 'Made. Open it when you are ready.')) onClose();
      }}>
        <FieldRow field={{ label: 'Name' }}>{(i) => <input id={i} autoFocus required maxLength={100} value={v.name} onChange={(e) => set({ ...v, name: e.target.value, ...(!start.id && v.slug === slugOf(v.name) && { slug: slugOf(e.target.value) }) })} />}</FieldRow>
        <FieldRow field={{ label: 'Address ends in' }}>{(i) => <input id={i} required pattern="[a-z0-9][a-z0-9\-]{1,48}" title="Small letters, numbers and dashes" value={v.slug} onChange={(e) => put('slug', e.target.value)} />}</FieldRow>
        {num('minutes', 'Minutes', 5, 480)}
        <FieldRow field={{ label: 'Place or video link (shown after booking)' }}>{(i) => <input id={i} value={v.place ?? ''} onChange={(e) => put('place', e.target.value)} />}</FieldRow>
        <FieldRow field={{ label: 'Welcome text' }}>{(i) => <textarea id={i} rows={3} value={v.intro ?? ''} onChange={(e) => put('intro', e.target.value)} />}</FieldRow>
        <h3>When</h3><p><small>In your time zone, {schema.timezone.replace(/_/g, ' ')}.</small></p>
        {hours.map((h, i) => <div key={i} className="actions"><select aria-label="Day" value={h.day} onChange={(e) => hour(i, { day: Number(e.target.value) })}>{DAYS.map((d, j) => <option key={d} value={j + 1}>{d}</option>)}</select>
          <input type="time" aria-label="From" required value={h.from} onChange={(e) => hour(i, { from: e.target.value })} /><input type="time" aria-label="To" required value={h.to} onChange={(e) => hour(i, { to: e.target.value })} />
          <button type="button" className="icon" aria-label={`Remove ${DAYS[h.day - 1]}`} onClick={() => put('hours', hours.filter((_, j) => j !== i))}><X size={16} /></button></div>)}
        <button type="button" onClick={() => put('hours', [...hours, { day: 1, from: '09:00', to: '17:00' }])}>Add hours</button>
        {num('notice_hours', 'Not sooner than, in hours', 0, 720)}{num('days_ahead', 'Up to how many days ahead', 1, 365)}{num('gap', 'Minutes kept free around meetings', 0, 240)}
        <footer><button className="main" disabled={!hours.length}>Save</button><button type="button" onClick={onClose}>Cancel</button></footer>
      </form>
    </Panel>
  );
}
