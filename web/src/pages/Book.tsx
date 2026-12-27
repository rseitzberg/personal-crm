import { useEffect, useState } from 'react';
import { type Json, api, explain } from '../api';
import { toCalendar } from '../lib';

const time = (s: string) => new Date(s).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const dayOf = (s: string) => new Date(s).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

const Back = () => (import.meta.env.VITE_DEMO ? <p><a href="#/meetings/pages">Back to the CRM</a> <small>(only in this made-up version)</small></p> : null);

/** What people outside see. No sign-in, and nothing from the CRM but free times. Times are in the visitor's own time zone. */
export function Book({ slug }: { slug: string }) {
  const [page, setPage] = useState<Json | null>(null), [from, setFrom] = useState<string | null>(null), [at, setAt] = useState(''), [v, set] = useState<Json>({ name: '', email: '', phone: '', note: '' }), [error, setError] = useState(''), [done, setDone] = useState<Json | null>(null), [busy, setBusy] = useState(false);
  const ask = (action: string, args: Json) => api().rpc('book', { slug, action, args });
  const load = () => ask('page', from ? { from } : {}).then((p) => setPage(p), (e) => setError(explain(e)));
  useEffect(() => { void load(); }, [slug, from]);
  if (done) return <main className="book"><h1>You're booked</h1><p>{done.name}, {dayOf(done.at)} at {time(done.at)}, {done.minutes} minutes.</p>{done.place && <p className="long">{/^https?:\/\//.test(done.place) ? <a href={done.place} rel="noreferrer noopener">{done.place}</a> : done.place}</p>}<p><a className="button" href={toCalendar({ title: done.name, due_at: done.at, minutes: done.minutes, place: done.place })} target="_blank" rel="noreferrer noopener">Add to Google Calendar</a></p><Back /></main>;
  if (!page) return <main className="book"><p role={error ? 'alert' : undefined}>{error || 'Looking for free times…'}</p><Back /></main>;
  const days = new Map<string, string[]>(); for (const t of page.times as string[]) days.set(dayOf(t), [...(days.get(dayOf(t)) ?? []), t]);
  const start = from ?? page.today, field = (k: string, label: string, type: string, required = false) => <div className="field"><label htmlFor={`b-${k}`}>{label}</label><input id={`b-${k}`} type={type} required={required} autoComplete={{ name: 'name', email: 'email', phone: 'tel' }[k]} value={v[k]} onChange={(e) => set({ ...v, [k]: e.target.value })} /></div>;
  return (
    <main className="book">
      <h1>{page.name}</h1><p>{page.minutes} minutes</p>{page.intro && <p className="long">{page.intro}</p>}
      {error && <p className="problem" role="alert">{error}</p>}
      {at ? (
        <form onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setError('');
          try { setDone(await ask('book', { ...v, at })); } catch (x) { setError(explain(x)); if (/^taken/.test((x as Error).message)) { setAt(''); void load(); } }
          setBusy(false);
        }}>
          <p><b>{dayOf(at)} at {time(at)}</b> <button type="button" className="link" onClick={() => setAt('')}>Pick another time</button></p>
          {field('name', 'Your name', 'text', true)}{field('email', 'Email', 'email', true)}{field('phone', 'Phone (optional)', 'tel')}
          <div className="field"><label htmlFor="b-note">What is it about? (optional)</label><textarea id="b-note" rows={3} maxLength={1000} value={v.note} onChange={(e) => set({ ...v, note: e.target.value })} /></div>
          <button className="main" disabled={busy}>Book it</button>
        </form>
      ) : <>
        <p><small>Times are in your time zone, {Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, ' ')}.</small></p>
        {[...days].map(([d, ts]) => <section key={d}><h2>{d}</h2><div className="times">{ts.map((t) => <button key={t} onClick={() => { setAt(t); setError(''); }}>{time(t)}</button>)}</div></section>)}
        {!days.size && <p>No free times in these two weeks.</p>}
        <p className="actions"><button disabled={start <= page.today} onClick={() => setFrom(plus(start, -14))}>Earlier</button><button disabled={plus(start, 14) > page.last_day} onClick={() => setFrom(plus(start, 14))}>Later</button></p></>}
      <Back />
    </main>
  );
}
