import { Calendar, CheckSquare, Mail, Phone } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Json } from '../api';
import { go, hrefOf, toCalendar, useRead, when } from '../lib';
import { callHref } from './Calls';
import { By, CreatePanel, Empty, FieldRow, Input, Panel, Problem, outgoing, useApp } from '../ui';

const ICON: Record<string, any> = { call: Phone, email: Mail, meeting: Calendar, todo: CheckSquare };
const open = { field: 'status', op: 'neq', value: 'completed' };
const VIEWS: Record<string, [string, Json]> = {
  open: ['All open', open],
  today: ['Due today', { and: [open, { field: 'due_at', op: 'today' }] }],
  overdue: ['Overdue', { and: [open, { field: 'due_at', op: 'past' }] }],
  mine: ['Assigned to me', { and: [open, { field: 'assigned_to', value: 'me' }] }],
  bots: ['From bots', { and: [open, { field: 'source_agent', op: 'not_empty' }] }],
  done: ['Completed', { field: 'status', value: 'completed' }],
};

const Place = ({ at }: { at: string }) => (/^https?:\/\//.test(at) ? <a href={at} target="_blank" rel="noreferrer noopener">Join</a> : <>{at}</>);

export function TaskRow({ t }: { t: Json }) {
  const { save } = useApp(), Icon = ICON[t.task_type] ?? CheckSquare, done = t.status === 'completed', late = !done && t.due_at && new Date(t.due_at) < new Date();
  const on = ['contact', 'company', 'deal'].map((k) => t.links_[k]).filter(Boolean) as Json[];
  return (
    <li className={done ? 'task done' : 'task'}>
      <input type="checkbox" checked={done} aria-label={`${done ? 'Reopen' : 'Finish'}: ${t.title}`}
        onChange={() => void save([done ? { op: 'update', object: 'task', id: t.id, values: { status: 'pending' } } : { op: 'complete_task', id: t.id }], done ? 'Task reopened' : 'Task done')} />
      <div>
        <p><Icon size={16} aria-hidden /> <a href={hrefOf('task', t.id)}>{t.title}</a>{t.priority === 'high' && <span className="tag">High</span>}{t.status === 'snoozed' && <span className="tag">Snoozed</span>}</p>
        <small>{t.due_at && <span className={late ? 'late' : undefined}>{when(t.due_at)}</span>}{t.task_type === 'meeting' && t.minutes && ` · ${t.minutes} minutes`}{t.task_type === 'meeting' && t.place && <> · <Place at={t.place} /></>}
          {on.map((o) => <span key={o.id}> · <a href={hrefOf(o.object, o.id)}>{o.title}</a></span>)}
          {t.source_agent && <> · <By who={t.source_agent} kind="bot" /></>}</small>
        {t.reasoning && !done && <p className="why">{t.reasoning}</p>}
      </div>
      {t.task_type === 'call' && t.links_.phone && !done && <a className="button" href={`tel:${t.links_.phone.replace(/[^\d+]/g, '')}`} aria-label={`Call ${t.links_.phone}`}><Phone size={16} aria-hidden /> <span>{t.links_.phone}</span></a>}
    </li>
  );
}

export function Tasks({ query }: { query: URLSearchParams }) {
  const [view, setView] = useState('open'), [q, setQ] = useState(''), [offset, setOffset] = useState(0), [adding, setAdding] = useState(false), openId = query.get('open');
  const { data, error } = useRead('list', { object: 'task', q, filter: VIEWS[view][1], limit: 50, offset, sort: view === 'done' ? [{ field: 'completed_at', dir: 'desc' }] : [{ field: 'due_at' }] });
  return (
    <>
      <header className="page"><h1>Tasks</h1><button className="main" onClick={() => setAdding(true)}>New task</button></header>
      <div className="tools"><div className="tabs" role="group" aria-label="Task views">{Object.entries(VIEWS).map(([k, [n]]) => <button key={k} aria-pressed={k === view} onClick={() => { setView(k); setOffset(0); }}>{n}</button>)}</div>
        <input type="search" placeholder="Search tasks" aria-label="Search tasks" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} /></div>
      <Problem text={error} />
      <ul className="tasks">{data?.rows.map((t: Json) => <TaskRow key={t.id} t={t} />)}</ul>
      {data && !data.total && <Empty>No tasks here.</Empty>}
      {data && <Pages total={data.total} offset={offset} size={50} set={setOffset} />}
      {adding && <CreatePanel object="task" onClose={() => setAdding(false)} />}
      {openId && <TaskPanel key={openId} id={openId} onClose={() => go('#/tasks')} />}
    </>
  );
}
export function Pages({ total, offset, size, set }: { total: number; offset: number; size: number; set: (n: number) => void }) {
  if (total <= size) return <p className="pages">{total} in all</p>;
  return <p className="pages">{offset + 1} to {Math.min(offset + size, total)} of {total} <button disabled={!offset} onClick={() => set(offset - size)}>Back</button> <button disabled={offset + size >= total} onClick={() => set(offset + size)}>Next</button></p>;
}

function TaskPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const { schema, save } = useApp(), { data, error } = useRead('record', { object: 'task', id }), t = data?.record as Json | undefined;
  const [v, set] = useState<Json>({}), [said, setSaid] = useState(''), [outcome, setOutcome] = useState('');
  useEffect(() => { set({}); }, [t?.updated_at]);
  if (!t) return error ? <Panel title="Task" onClose={onClose}><Problem text={error} /></Panel> : null;
  const done = t.status === 'completed', cur = { ...t, ...v }, f = (k: string) => schema.fields.task.find((x) => x.key === k)!;
  const row = (k: string) => <FieldRow key={k} field={f(k)}>{(i) => <Input id={i} field={f(k)} value={cur[k]} row={cur} onChange={(x) => set({ ...v, [k]: x })} />}</FieldRow>;
  const custom = schema.fields.task.filter((x) => !x.standard).map((x) => x.key);
  const values = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, outgoing(f(k), x)]));
  return (
    <Panel title={t.title} onClose={onClose}>
      {t.source_agent && <div className="from-bot"><p>Queued by <By who={t.source_agent} kind="bot" /></p>{t.reasoning && <><h3>Why</h3><p className="long">{t.reasoning}</p></>}{t.suggested_script && <><h3>Talking points</h3><p className="long">{t.suggested_script}</p></>}</div>}
      {t.task_type === 'call' && <p className="actions">{t.links_.phone && <a className="button main" href={`tel:${t.links_.phone.replace(/[^\d+]/g, '')}`}><Phone size={16} aria-hidden /> Call {t.links_.phone}</a>}<a className="button" href={callHref(id)}>Open call screen</a></p>}
      {t.task_type === 'meeting' && t.due_at && <p className="actions">{t.place && <Place at={t.place} />}{!done && <a className="button" href={toCalendar(t)} target="_blank" rel="noreferrer noopener">Add to Google Calendar</a>}</p>}
      {!done && <form className="finish" onSubmit={async (e) => { e.preventDefault(); if (await save([{ op: 'complete_task', id, text: said, ...(outcome && { outcome }) }], 'Task done')) onClose(); }}>
        {t.task_type === 'call' && <FieldRow field={{ label: 'How did it go?' }}>{(i) => <Input id={i} field={f('outcome')} value={outcome} onChange={(x) => setOutcome(x ?? '')} />}</FieldRow>}
        <FieldRow field={{ label: 'Notes' }}>{(i) => <textarea id={i} rows={3} value={said} onChange={(e) => setSaid(e.target.value)} />}</FieldRow>
        <button className="main">Finish task</button>
      </form>}
      <form onSubmit={async (e) => { e.preventDefault(); await save([{ op: 'update', object: 'task', id, values }]); }}>
        <h3>Details</h3>
        {['title', 'task_type', 'due_at', 'priority', 'status'].map(row)}{cur.status === 'snoozed' && row('snoozed_until')}{cur.task_type === 'meeting' && ['minutes', 'place'].map(row)}
        {['contact_id', 'company_id', 'deal_id', 'description'].map(row)}{!t.source_agent && ['suggested_script'].map(row)}{done && ['outcome', 'next_step', 'next_date'].map(row)}{custom.map(row)}
        <footer><button className="main" disabled={!Object.keys(v).length}>Save changes</button>
          <button type="button" onClick={async () => { if (await save([{ op: 'archive', object: 'task', id }], 'Task archived')) onClose(); }}>Archive</button></footer>
      </form>
    </Panel>
  );
}
