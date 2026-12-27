import { useState } from 'react';
import type { Json } from '../api';
import { go, useRead } from '../lib';
import { Empty, Problem, RecordPicker } from '../ui';
import { Log } from './Log';
import { Entry, SAID } from './Timeline';

const KINDS: [string, string, string[]][] = [['', 'All', [...SAID, 'task_completed']], ['texts', 'Texts', ['text']], ['social', 'Social media', ['social']], ['calls', 'Calls', ['call']], ['emails', 'Emails', ['email']], ['notes', 'Notes', ['note']], ['meetings', 'Meetings', ['meeting']], ['tasks', 'Tasks', ['task_created', 'task_completed']]];

/** Everything that happened, with everyone. What is picked is in the address, so Back returns to the same list. */
export function Activity({ query }: { query: URLSearchParams }) {
  const [adding, setAdding] = useState(false), kind = KINDS.find(([k]) => k === query.get('kind')) ?? KINDS[0], who = query.get('who'), every = !kind[0] && query.get('changes') === 'yes';
  const { data: person, error: gone } = useRead(who ? 'record' : null, { object: 'contact', id: who });
  const set = (k: string, v: string | null) => { const q = new URLSearchParams(query); if (v) q.set(k, v); else q.delete(k); go(`#/activity${`${q}` && `?${q}`}`); };
  const args = { limit: 50, ...(who && { object: 'contact', id: who }), ...(!every && { kinds: kind[2] }) };
  return (
    <>
      <header className="page"><h1>Activity</h1><button className="main" onClick={() => setAdding(true)}>Log something</button></header>
      <div className="tabs" role="group" aria-label="Show">{KINDS.map(([k, label]) => <button key={k} aria-pressed={k === kind[0]} onClick={() => set('kind', k)}>{label}</button>)}</div>
      <div className="narrow"><RecordPicker key={(who ?? '') + (person?.record.title_ ?? gone ?? '')} object="contact" value={who} title={person?.record.title_ ?? (gone ? 'Not found' : '…')} onPick={(x) => set('who', x?.id ?? null)} />
        {!kind[0] && <label className="check"><input type="checkbox" checked={every} onChange={(e) => set('changes', e.target.checked ? 'yes' : null)} /> Also show new tasks and changes to records</label>}</div>
      <Page key={JSON.stringify(args)} args={args} />
      {adding && <Log onClose={() => setAdding(false)} />}
    </>
  );
}

const dayOf = (at: string) => new Date(at).toDateString();
const named = (d: string) => {
  const ago = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  return ago === 0 ? 'Today' : ago === 1 ? 'Yesterday' : new Date(d).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', ...(new Date(d).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
};

/** Fifty at a time; each part asks for what came before its last one. */
function Page({ args, after }: { args: Json; after?: Json }) {
  const [older, setOlder] = useState(false), { data, error } = useRead('timeline', { ...args, ...(after && { before: after.at, before_seq: after.seq }) });
  if (!data) return <Problem text={error} />;
  const items = data.items as Json[], days = [...new Set(items.map((a) => dayOf(a.at)))], last = items.at(-1);
  return (
    <>
      {days.map((d) => <section key={d} className="day">{!(after && dayOf(after.at) === d) && <h2>{named(d)}</h2>}<ul className="timeline">{items.filter((a) => dayOf(a.at) === d).map((a) => <Entry key={a.id} a={a} />)}</ul></section>)}
      {!items.length && !after && <Empty>Nothing here yet.</Empty>}
      {data.more && last && (older ? <Page key={last.id} args={args} after={last} /> : <button onClick={() => setOlder(true)}>Show older</button>)}
    </>
  );
}
