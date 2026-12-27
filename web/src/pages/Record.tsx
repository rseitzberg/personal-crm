import { Star, X } from 'lucide-react';
import { useState } from 'react';
import type { Json, Obj, Op } from '../api';
import { type Field, dealField, day, MANY, NAME, PLURAL, go, hrefOf, money, useRead } from '../lib';
import { CreatePanel, Empty, FieldRow, Input, Panel, Problem, RecordPicker, Value, outgoing, useApp } from '../ui';
import { EmailPanel } from './Emails';
import { TaskRow } from './Tasks';
import { Timeline } from './Timeline';

const ENDS: Obj[] = ['contact', 'company', 'deal'];
export function RecordPage({ object, id }: { object: Obj; id: string }) {
  const { data, error } = useRead('record', { object, id }), { schema, save } = useApp();
  const [full, setFull] = useState(false), [doing, setDoing] = useState<'note' | 'call' | 'email' | 'meeting' | 'task' | 'plan' | 'merge' | 'write' | null>(null);
  if (!data) return <Problem text={error} />;
  const r = data.record as Json, rid = r.id as string;
  const pipe = object === 'deal' ? schema.pipelines.find((p) => p.id === r.pipeline_id) : undefined;
  const fields = schema.fields[object].flatMap((f) => dealField(f, pipe) ?? (r[f.key] != null && f.key === 'amount' ? f : [])).filter((f) => full || ['email', 'phone'].includes(f.key) || (r[f.key] != null && r[f.key] !== '' && !(Array.isArray(r[f.key]) && !r[f.key].length)));
  const task = { [`${object}_id`]: rid, links_: { [object]: { title: r.title_ } } };
  return (
    <>
      <p className="crumb"><a href={`#/${PLURAL[object]}`}>{MANY[object]}</a></p>
      {data.moved && <p className="notice">This record was merged into the one below.</p>}
      {r.archived_at && <p className="notice">This record is archived. <button onClick={() => void save([{ op: 'restore', object, id: rid }], 'Brought back')}>Bring it back</button></p>}
      <div className="record">
        <section className="left">
          <h1>{r.title_}</h1>
          {object === 'deal' && <p className="sub">{[money(r.amount, r.currency), pipe?.sales === false && pipe.name, r.links_.stage].filter(Boolean).join(' · ')}</p>}
          {object === 'contact' && (r.job_title || r.links_.company) && <p className="sub">{[r.job_title, r.links_.company?.title].filter(Boolean).join(', ')}</p>}
          <div className="actions">
            {r.phone && <a className="button" href={`tel:${r.phone.replace(/[^\d+]/g, '')}`}>Call</a>}
            {object === 'contact' && r.email && !r.archived_at && <button onClick={() => setDoing('write')}>Write email</button>}
            <button onClick={() => setDoing('note')}>Add note</button><button onClick={() => setDoing('task')}>Add task</button><button onClick={() => setDoing('plan')}>Plan meeting</button>
            <button onClick={() => setDoing('call')}>Log call</button><button onClick={() => setDoing('email')}>Log email</button><button onClick={() => setDoing('meeting')}>Log meeting</button>
          </div>
          <dl className="props">{fields.map((f) => <Prop key={f.key} f={f} object={object} r={r} />)}</dl>
          <div className="actions">
            <button aria-expanded={full} onClick={() => setFull(!full)}>{full ? 'Hide empty fields' : 'Show empty fields'}</button>
            {object !== 'deal' && <button onClick={() => setDoing('merge')}>Merge with another</button>}
            {!r.archived_at && <button onClick={async () => { if (await save([{ op: 'archive', object, id: rid }], `${NAME[object]} archived`)) go(`#/${PLURAL[object]}`); }}>Archive</button>}
          </div>
        </section>
        <div className="mid"><Timeline object={object} id={rid} /></div>
        <aside className="right">
          {ENDS.filter((o) => o !== object).map((o) => <Linked key={o} object={o} from={{ object, id: rid }} links={data.links.filter((l: Json) => l.object === o)} />)}
          {object === 'contact' && <Dates id={rid} list={data.dates} />}
          {object === 'contact' && <Relations id={rid} title={r.title_} list={data.relations} />}
          {data.segments.length > 0 && <section><h2>Segments</h2><p>{data.segments.map((s: Json, i: number) => <span key={s.id}>{i > 0 && ', '}<a href={`#/${PLURAL[object]}?segment=${s.id}`}>{s.name}</a></span>)}</p></section>}
          <section><h2>Open tasks</h2><ul className="tasks">{data.open_tasks.map((t: Json) => <TaskRow key={t.id} t={t} />)}</ul>{!data.open_tasks.length && <Empty>None.</Empty>}</section>
        </aside>
      </div>
      {doing === 'task' && <CreatePanel object="task" start={task} onClose={() => setDoing(null)} />}
      {doing === 'write' && <EmailPanel start={{ to: [{ id: rid, title: r.title_ }] }} onClose={() => setDoing(null)} />}
      {doing === 'plan' && <CreatePanel object="task" start={{ ...task, title: `Meeting with ${r.title_}`, task_type: 'meeting', minutes: 30 }} onClose={() => setDoing(null)} />}
      {doing === 'merge' && <Merge object={object} r={r} onClose={() => setDoing(null)} />}
      {doing && doing !== 'task' && doing !== 'plan' && doing !== 'merge' && doing !== 'write' && <Log kind={doing} on={{ object, id: rid }} links={data.links} onClose={() => setDoing(null)} />}
    </>
  );
}

function Prop({ f, object, r }: { f: Field; object: Obj; r: Json }) {
  const { save } = useApp(), [v, set] = useState<any>(undefined), editing = v !== undefined;
  const store = async (x: any) => {
    const out = outgoing(f, x);
    if (JSON.stringify(out ?? null) !== JSON.stringify(r[f.key] ?? null) && !(await save([{ op: 'update', object, id: r.id, values: { [f.key]: out } }]))) return;
    set(undefined);
  };
  return (
    <div className="prop"><dt>{f.label}</dt><dd>
      {editing ? <form onSubmit={(e) => { e.preventDefault(); void store(v); }} onKeyDown={(e) => e.key === 'Escape' && set(undefined)}>
        <Input field={f} value={v} row={r} autoFocus onChange={set} /><button className="main">Save</button><button type="button" onClick={() => set(undefined)}>Cancel</button></form>
        : <><Value field={f} value={r[f.key]} row={r} />{!f.read_only && !r.archived_at && <button className="link" aria-label={`Edit ${f.label.toLowerCase()}`} onClick={() => set(r[f.key] ?? null)}>Edit</button>}</>}
    </dd></div>
  );
}

function Linked({ object: o, from, links }: { object: Obj; from: { object: Obj; id: string }; links: Json[] }) {
  const { save, schema } = useApp(), [adding, setAdding] = useState(false), [making, setMaking] = useState<Json | null>(null);
  const word = PLURAL[o], canPrimary = (o === 'company') || (o === 'contact' && from.object === 'deal');
  const op = (kind: string, id: string, more = {}): Op => ({ op: kind, a: from, b: { object: o, id }, ...more });
  return (
    <section>
      <h2>{MANY[o]} <button className="link" onClick={() => setAdding(!adding)}>{adding ? 'Close' : 'Add'}</button></h2>
      {adding && <RecordPicker object={o} autoFocus onPick={async (x) => { if (x && (await save([op('link', x.id)], 'Linked'))) setAdding(false); }}
        onCreate={(n) => { const [first, ...rest] = n.split(/\s+/); setMaking(o === 'contact' ? { first_name: first, last_name: rest.join(' ') } : { name: n }); }} />}
      <ul className="cards">{links.map((l) => (
        <li key={l.id}><div><a href={hrefOf(o, l.id)}>{l.title}</a>{l.primary && canPrimary && <span className="tag">Primary</span>}
          <small>{o === 'deal' ? [money(l.info.amount, l.info.currency), l.info.stage].filter(Boolean).join(', ') : [l.info.job_title, l.info.email ?? l.info.domain, l.info.phone].filter(Boolean).join(', ')}</small></div>
          {canPrimary && !l.primary && <button className="icon" aria-label={`Make ${l.title} primary`} title="Make primary" onClick={() => void save([op('link', l.id, { primary: true })])}><Star size={16} /></button>}
          <button className="icon" aria-label={`Unlink ${l.title}`} title="Unlink" onClick={() => void save([op('unlink', l.id)], 'Unlinked')}><X size={16} /></button></li>))}</ul>
      {!links.length && !adding && <Empty>None linked.</Empty>}
      {links.length > 0 && <a href={`#/${word}?as=table&linked=${from.object}&id=${from.id}`}>View all in a table</a>}
      {making && <CreatePanel object={o} start={o === 'deal' ? { pipeline_id: schema.pipelines[0]?.id, ...making } : making} linkTo={from} onClose={() => { setMaking(null); setAdding(false); }} />}
    </section>
  );
}

/** Anniversaries and other days worth remembering. The birthday has its own field. */
function Dates({ id, list }: { id: string; list: Json[] }) {
  const { save } = useApp(), [adding, setAdding] = useState(false), [what, setWhat] = useState(''), [on, setOn] = useState(''), [yearly, setYearly] = useState(true);
  return (
    <section>
      <h2>Dates that matter <button className="link" onClick={() => setAdding(!adding)}>{adding ? 'Close' : 'Add'}</button></h2>
      {adding && <form onSubmit={async (e) => { e.preventDefault(); if (await save([{ op: 'set_date', contact: id, what, on, yearly }], 'Date saved')) { setAdding(false); setWhat(''); setOn(''); setYearly(true); } }}>
        <FieldRow field={{ label: 'What is it?' }}>{(i) => <><input id={i} autoFocus required maxLength={60} list="dates" placeholder="Wedding anniversary" value={what} onChange={(e) => setWhat(e.target.value)} />
          <datalist id="dates">{['Wedding anniversary', 'Work anniversary', 'Name day', 'First met', 'In memory of'].map((x) => <option key={x} value={x} />)}</datalist></>}</FieldRow>
        <FieldRow field={{ label: 'Date' }}>{(i) => <input id={i} type="date" required value={on} onChange={(e) => setOn(e.target.value)} />}</FieldRow>
        <label className="check"><input type="checkbox" checked={yearly} onChange={(e) => setYearly(e.target.checked)} /> Comes back every year</label>
        <button className="main">Save</button></form>}
      <ul className="cards">{list.map((x) => <li key={x.what}><div>{x.what}<small>{day(x.on)}{x.yearly && ', every year'}</small></div>
        <button className="icon" aria-label={`Remove ${x.what}`} title="Remove" onClick={() => void save([{ op: 'remove_date', contact: id, what: x.what }], 'Removed')}><X size={16} /></button></li>)}</ul>
      {!list.length && !adding && <Empty>None yet.</Empty>}
    </section>
  );
}

/** Family, friends, neighbours: how this person is related to others in the CRM. */
function Relations({ id, title, list }: { id: string; title: string; list: Json[] }) {
  const { save } = useApp(), [adding, setAdding] = useState(false), [who, setWho] = useState<{ id: string; title: string } | null>(null), [what, setWhat] = useState('');
  return (
    <section>
      <h2>Related people <button className="link" onClick={() => setAdding(!adding)}>{adding ? 'Close' : 'Add'}</button></h2>
      {adding && <form onSubmit={async (e) => { e.preventDefault(); if (who && (await save([{ op: 'relate', contact: id, other: who.id, what }], 'Saved'))) { setAdding(false); setWho(null); setWhat(''); } }}>
        <RecordPicker object="contact" value={who?.id} title={who?.title} autoFocus onPick={setWho} />
        <FieldRow field={{ label: `${who?.title ?? 'They'} ${who ? 'is' : 'are'} ${title}'s` }}>{(i) => <><input id={i} required maxLength={60} list="relations" placeholder="Sister, friend, landlord" value={what} onChange={(e) => setWhat(e.target.value)} />
          <datalist id="relations">{['Partner', 'Spouse', 'Mother', 'Father', 'Son', 'Daughter', 'Brother', 'Sister', 'Friend', 'Neighbor', 'Colleague', 'Manager'].map((x) => <option key={x} value={x} />)}</datalist></>}</FieldRow>
        <button className="main" disabled={!who || who.id === id}>Save</button></form>}
      <ul className="cards">{list.map((x) => <li key={x.id}><div><a href={hrefOf('contact', x.id)}>{x.title}</a><small>{x.is}</small></div>
        <button className="icon" aria-label={`Remove relation with ${x.title}`} title="Remove" onClick={() => void save([{ op: 'unrelate', contact: id, other: x.id }], 'Removed')}><X size={16} /></button></li>)}</ul>
      {!list.length && !adding && <Empty>None yet.</Empty>}
    </section>
  );
}

function Log({ kind, on, links, onClose }: { kind: 'note' | 'call' | 'email' | 'meeting'; on: { object: Obj; id: string }; links: Json[]; onClose: () => void }) {
  const { save, schema } = useApp(), [text, setText] = useState(''), [title, setTitle] = useState(''), [outcome, setOutcome] = useState(''), [at, setAt] = useState<string | null>(null), [also, setAlso] = useState<string[]>([]);
  const f = schema.fields.task.find((x) => x.key === 'outcome')!;
  return (
    <Panel title={{ note: 'Add note', call: 'Log call', email: 'Log email', meeting: 'Log meeting' }[kind]} onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        const to = [on, ...links.filter((l) => also.includes(l.id)).map((l) => ({ object: l.object, id: l.id }))];
        if (await save([{ op: 'log', kind, text, on: to, ...(title && { title }), ...(outcome && { outcome }), ...(at && { at }) }], 'Added to the timeline')) onClose();
      }}>
        {(kind === 'email' || kind === 'meeting') && <FieldRow field={{ label: kind === 'email' ? 'Subject' : 'Title' }}>{(i) => <input id={i} value={title} onChange={(e) => setTitle(e.target.value)} />}</FieldRow>}
        <FieldRow field={{ label: kind === 'note' ? 'Note' : 'What happened' }}>{(i) => <textarea id={i} rows={6} autoFocus value={text} onChange={(e) => setText(e.target.value)} />}</FieldRow>
        {kind === 'call' && <FieldRow field={f}>{(i) => <Input id={i} field={f} value={outcome} onChange={(x) => setOutcome(x ?? '')} />}</FieldRow>}
        {kind !== 'note' && <FieldRow field={{ label: 'When (now, if left empty)' }}>{(i) => <Input id={i} field={{ ...f, type: 'datetime' }} value={at} onChange={setAt} />}</FieldRow>}
        {links.length > 0 && <fieldset><legend>Also show it on</legend>{links.map((l) => <label key={l.id} className="check"><input type="checkbox" checked={also.includes(l.id)} onChange={(e) => setAlso(e.target.checked ? [...also, l.id] : also.filter((x) => x !== l.id))} /> {l.title}</label>)}</fieldset>}
        <footer><button className="main">Save</button><button type="button" onClick={onClose}>Cancel</button></footer>
      </form>
    </Panel>
  );
}

function Merge({ object, r, onClose }: { object: Obj; r: Json; onClose: () => void }) {
  const { save } = useApp(), [other, set] = useState<{ id: string; title: string } | null>(null);
  return (
    <Panel title={`Merge into ${r.title_}`} onClose={onClose}>
      <p>Pick the duplicate. Its history, links and tasks move here, and it fills any empty fields. Where both have a value, {r.title_} wins.</p>
      <RecordPicker object={object} value={other?.id} title={other?.title} autoFocus onPick={set} />
      <footer><button className="main" disabled={!other || other.id === r.id} onClick={async () => { if (await save([{ op: 'merge', object, keep: r.id, lose: other!.id }], 'Merged')) onClose(); }}>Merge</button><button onClick={onClose}>Cancel</button></footer>
    </Panel>
  );
}
