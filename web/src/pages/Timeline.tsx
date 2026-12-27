import { ArrowRightLeft, Calendar, CheckSquare, FileUp, GitMerge, Link2, Mail, MessageCircle, MessageSquare, Pencil, Phone, Plus, StickyNote, Trash2 } from 'lucide-react';
import { useState } from 'react';
import type { Json, Obj } from '../api';
import { type Field, hrefOf, show, useRead, when } from '../lib';
import { By, Empty, Problem, useApp } from '../ui';

/** What someone wrote down, as opposed to what the CRM records by itself. */
export const SAID = ['note', 'call', 'email', 'meeting', 'text', 'social'];
const wordFor = (a: Json) => (a.kind === 'social' ? `${a.data.network} message` : { note: 'Note', call: 'Call', email: 'Email', meeting: 'Meeting', text: 'Text message' }[a.kind as string]);
const toward = (a: Json) => (a.data.direction ? (a.data.direction === 'in' ? 'from' : 'to') : a.kind === 'note' ? 'about' : 'with');
const ICON: Record<string, any> = { note: StickyNote, call: Phone, email: Mail, meeting: Calendar, text: MessageSquare, social: MessageCircle, task_created: CheckSquare, task_completed: CheckSquare, created: Plus, updated: Pencil, stage_changed: ArrowRightLeft, linked: Link2, unlinked: Link2, merged: GitMerge, archived: Trash2, restored: Plus, imported: FileUp };

export function Entry({ a, here }: { a: Json; here?: string }) {
  const { schema, save } = useApp(), Icon = ICON[a.kind] ?? Pencil, authored = SAID.includes(a.kind);
  const on = (a.on as Json[]).filter((o) => o && o.id !== here), main = (authored && on.find((o) => o.object === 'contact')) || (on[0] ?? a.on[0]), other = authored && !here ? on.filter((o) => o !== main) : on, title = <b>{main && !here ? <a href={hrefOf(main.object, main.id)}>{main.title}</a> : a.title}</b>;
  const val = (c: Json, v: any) => {
    const f = (Object.values(schema.fields).flat() as Field[]).find((x) => x.key === c.field);
    return v == null || (Array.isArray(v) && !v.length) ? 'empty' : f ? show(f, v, schema) || (f.type === 'record' ? 'another record' : String(v)) : String(v);
  };
  const line = () => {
    switch (a.kind) {
      case 'created': return <>{title} was added</>;
      case 'archived': return <>{title} was archived</>;
      case 'restored': return <>{title} was brought back</>;
      case 'updated': return <>{!here && <>{title}: </>}{a.data.changes.map((c: Json, i: number) => <span key={c.field}>{i > 0 && '; '}{c.label} changed from <i>{val(c, c.from)}</i> to <i>{val(c, c.to)}</i></span>)}</>;
      case 'stage_changed': return <>{!here && <>{title} </>}moved from <i>{a.data.from}</i> to <i>{a.data.to}</i></>;
      case 'imported': return <>Import finished: <a href="#/import">{a.title}</a>. {a.data.created} added, {a.data.updated} updated{a.data.failed > 0 && `, ${a.data.failed} left out`}</>;
      case 'merged': return <>{a.data.from} was merged into {title}</>;
      case 'linked': case 'unlinked': { const [x, y] = a.data.ends; const e = (o: Json) => <a href={hrefOf(o.object, o.id)}>{o.title}</a>; return <>{e(x)} and {e(y)} were {a.kind}{a.data.what && ` (${a.data.what})`}</>; }
      case 'task_created': return <>Task added: {a.title}</>;
      case 'task_completed': return <>Task done: {a.title}{a.data.outcome && <> ({show(schema.fields.task.find((f) => f.key === 'outcome')!, a.data.outcome, schema).toLowerCase()})</>}{a.data.next_step && <>. Next: {a.data.next_step}</>}</>;
      default: return here ? <b>{a.title ?? wordFor(a)}{!a.title && a.data.direction && (a.data.direction === 'in' ? ' from them' : ' from you')}</b>
        : <><b>{wordFor(a)}</b> {main && <>{toward(a)} {title}</>}{a.title && <>: {a.title}</>}</>;
    }
  };
  return (
    <li className={authored ? 'entry said' : 'entry'}>
      <Icon size={18} aria-hidden />
      <div>
        <p>{line()}</p>
        {a.body && <p className="long">{a.body}</p>}
        {a.data.source_url && /^https?:/i.test(a.data.source_url) && <p><a href={a.data.source_url} target="_blank" rel="noreferrer noopener">Open the source</a></p>}
        <small>{when(a.at)} · <By who={a.by} kind={a.by_kind} />
          {authored && a.data.outcome && <> · {String(a.data.outcome).replace('_', ' ')}</>}{authored && a.data.minutes && <> · {a.data.minutes} min</>}
          {authored && other.length > 0 && <> · {other.map((o, i) => <span key={o.id}>{i > 0 && ', '}<a href={hrefOf(o.object, o.id)}>{o.title}</a></span>)}</>}
          {authored && here && <> · <button className="link" onClick={() => void save([{ op: 'retract', id: a.id }], 'Removed')}>Remove</button></>}
        </small>
      </div>
    </li>
  );
}

const TABS: [string, string[] | null][] = [['All', null], ['Notes', ['note']], ['Emails', ['email']], ['Calls', ['call']], ['Messages', ['text', 'social']], ['Tasks', ['task_created', 'task_completed']], ['Meetings', ['meeting']]];
export function Timeline({ object, id }: { object: Obj; id: string }) {
  const [tab, setTab] = useState(0), [limit, setLimit] = useState(30), kinds = TABS[tab][1];
  const { data, error } = useRead('timeline', { object, id, limit, ...(kinds && { kinds }) });
  return (
    <section aria-label="Timeline">
      <div className="tabs" role="group" aria-label="Show">{TABS.map(([n], i) => <button key={n} aria-pressed={i === tab} onClick={() => setTab(i)}>{n}</button>)}</div>
      <Problem text={error} />
      <ul className="timeline">{data?.items.map((a: Json) => <Entry key={a.id} a={a} here={id} />)}</ul>
      {data && !data.items.length && <Empty>Nothing here yet.</Empty>}
      {data?.more && limit < 200 && <button onClick={() => setLimit(Math.min(limit + 50, 200))}>Show older</button>}
    </section>
  );
}
