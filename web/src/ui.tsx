import { X } from 'lucide-react';
import { type ReactNode, createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { type Json, type Obj, type Op, explain, read, undo, write } from './api';
import { type Field, type Schema, dealField, NAME, a, hrefOf, low, show, toLocalInput, useDebounced } from './lib';

type Toast = { id: number; text: string; bad?: boolean; undo?: string };
type Ctx = { schema: Schema; say: (text: string, o?: { bad?: boolean; undo?: string }) => void;
  /** Saves, says so with an Undo, and returns the result, or undefined if it did not work. */
  save: (ops: Op[], done?: string) => Promise<any>; attempt: <T>(p: Promise<T>, done?: string) => Promise<T | undefined> };
const AppCtx = createContext<Ctx>(null!);
export const useApp = () => useContext(AppCtx);

export function AppProvider({ schema, children }: { schema: Schema; children: ReactNode }) {
  const [toasts, set] = useState<Toast[]>([]), n = useRef(0);
  const close = (id: number) => set((t) => t.filter((x) => x.id !== id));
  const say: Ctx['say'] = (text, o = {}) => {
    const id = ++n.current;
    set((t) => [...t.slice(-2), { id, text, ...o }]);
    setTimeout(() => close(id), o.bad ? 9000 : 6000);
  };
  const attempt: Ctx['attempt'] = async (p, done) => { try { const r = await p; if (done) say(done); return r; } catch (e) { say(explain(e), { bad: true }); return undefined; } };
  const save: Ctx['save'] = async (ops, done = 'Saved') => {
    const r = await attempt(write(ops));
    if (r) {
      const dup = r.results?.flatMap((x: Json) => x.possible_duplicates ?? []) ?? [];
      say(dup.length ? `${done}. It may be the same as ${dup[0].title} (same ${dup[0].same}).` : done, { undo: r.review_id });
    }
    return r;
  };
  return (
    <AppCtx.Provider value={{ schema, say, save, attempt }}>
      {children}
      <div className="toasts" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={t.bad ? 'toast bad' : 'toast'}>
            <span>{t.text}</span>
            {t.undo && <button onClick={() => { close(t.id); void attempt(undo(t.undo!), 'Undone'); }}>Undo</button>}
            <button aria-label="Close" onClick={() => close(t.id)}><X size={16} /></button>
          </div>
        ))}
      </div>
    </AppCtx.Provider>
  );
}

export function Panel({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className={wide ? 'panel wide' : 'panel'} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onMouseDown={(e) => e.target === ref.current && onClose()}>
      <div className="panel-in">
        <header><h2>{title}</h2><button className="icon" aria-label="Close" onClick={onClose}><X size={20} /></button></header>
        {children}
      </div>
    </dialog>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
export const Problem = ({ text }: { text?: string }) => (text ? <p className="problem" role="alert">{text}</p> : null);
export const By = ({ who, kind }: { who: string; kind: string }) => <span className={kind === 'bot' ? 'by bot' : 'by'}>{kind === 'bot' ? `${who} (bot)` : who}</span>;

/** One input for any kind of field. Values go in and out the way the database keeps them. */
export function Input({ field: f, value, onChange, id, autoFocus, row }: { field: Field; value: any; onChange: (v: any) => void; id?: string; autoFocus?: boolean; row?: Json }) {
  const { schema } = useApp(), p = { id, autoFocus, 'aria-label': id ? undefined : f.label };
  const text = (type: string, extra = {}) => <input {...p} type={type} value={value ?? ''} onChange={(e) => onChange(e.target.value)} {...extra} />;
  const pick = (opts: { value: string; label: string }[], blank = true) => (
    <select {...p} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>{blank && <option value="">None</option>}{opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>);
  switch (f.type) {
    case 'longtext': return <textarea {...p} rows={3} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'number': case 'currency': return text('text', { inputMode: 'decimal' });
    case 'date': return text('date');
    case 'datetime': return <input {...p} type="datetime-local" value={value && /Z|[+-]\d\d:\d\d$/.test(value) ? toLocalInput(value) : value ?? ''}
      onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : null)} />;
    case 'email': return text('email'); case 'phone': return text('tel'); case 'url': return text('url');
    case 'boolean': return pick([{ value: 'true', label: 'Yes' }, { value: 'false', label: 'No' }]);
    case 'enum': return pick(f.options, !['task_type', 'priority', 'status'].includes(f.key));
    case 'user': return pick(schema.owners.map((o) => ({ value: o.id, label: o.name })));
    case 'pipeline': return pick(schema.pipelines.map((o) => ({ value: o.id, label: o.name })), false);
    case 'stage': {
      const pl = schema.pipelines.find((x) => x.id === row?.pipeline_id) ?? schema.pipelines[0];
      return pick((pl?.stages ?? []).map((o) => ({ value: o.id, label: o.name })), false);
    }
    case 'list': return <input {...p} type="text" placeholder="Separate with commas" value={Array.isArray(value) ? value.join(', ') : value ?? ''} onChange={(e) => onChange(e.target.value)} />;
    case 'record': return <RecordPicker id={id} object={f.key.replace('_id', '') as Obj} value={value} title={row?.links_?.[f.key.replace('_id', '')]?.title} onPick={(r) => onChange(r?.id ?? null)} />;
    default: return text('text');
  }
}
/** A stage of any pipeline. */
export function StagePick({ value, onChange, ...rest }: { value: any; onChange: (v: string) => void; id?: string; 'aria-label'?: string; required?: boolean }) {
  const { schema } = useApp();
  return <select {...rest} value={value ?? ''} onChange={(e) => onChange(e.target.value)}><option value="">Choose</option>{schema.pipelines.map((p) => <optgroup key={p.id} label={p.name}>{p.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>)}</select>;
}
/** What to send for a value typed into Input. */
export const outgoing = (f: Field, v: any) => (f.type === 'list' && typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : v === '' ? null : v);

export function FieldRow({ field, children }: { field: { label: string }; children: (id: string) => ReactNode }) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{field.label}</label>{children(id)}</div>;
}

export function RecordPicker({ object, value, title, onPick, onCreate, id, autoFocus }: { object: Obj; value?: string | null; title?: string; id?: string; autoFocus?: boolean; onPick: (r: { id: string; title: string } | null) => void; onCreate?: (name: string) => void }) {
  const [q, setQ] = useState(''), [name, setName] = useState(title), [hits, setHits] = useState<Json[]>([]), dq = useDebounced(q);
  useEffect(() => {
    let live = true;
    if (!dq.trim()) { setHits([]); return; }
    read('list', { object, q: dq, limit: 6 }).then((r) => live && setHits(r.rows), () => live && setHits([]));
    return () => { live = false; };
  }, [dq, object]);
  if (value) return <div className="picked"><span>{name ?? 'Chosen'}</span><button type="button" className="icon" aria-label={`Clear ${low(object)}`} onClick={() => { onPick(null); setQ(''); }}><X size={16} /></button></div>;
  return (
    <div className="picker">
      <input id={id} autoFocus={autoFocus} type="search" value={q} placeholder={`Find ${a(object)}`} aria-label={`Find ${a(object)}`} onChange={(e) => setQ(e.target.value)} />
      {dq.trim() && <ul>
        {hits.map((h) => <li key={h.id}><button type="button" onClick={() => { setName(h.title_); setQ(''); onPick({ id: h.id, title: h.title_ }); }}>{h.title_}<small>{h.email ?? h.domain ?? h.links_?.stage ?? h.phone ?? ''}</small></button></li>)}
        {onCreate && <li><button type="button" className="create" onClick={() => { onCreate(q.trim()); setQ(''); }}>Add “{q.trim()}” as a new {low(object)}</button></li>}
        {!hits.length && !onCreate && <li className="none">Nothing found</li>}
      </ul>}
    </div>
  );
}

/** A value on a page: links where a link helps. Click elsewhere to edit is up to the caller. */
export function Value({ field, value, row }: { field: Field; value: any; row?: Json }) {
  const { schema } = useApp(), s = show(field, value, schema, row);
  if (!s) return <span className="none">—</span>;
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  if (field.type === 'email') return <a href={`mailto:${s}`} onClick={stop}>{s}</a>;
  if (field.type === 'phone') return <a href={`tel:${s.replace(/[^\d+]/g, '')}`} onClick={stop}>{s}</a>;
  if (field.type === 'url' && /^https?:\/\//i.test(s)) return <a href={s} target="_blank" rel="noreferrer noopener" onClick={stop}>{s}</a>;
  if (field.type === 'record') return <a href={hrefOf(field.key.replace('_id', '') as Obj, value)} onClick={stop}>{s}</a>;
  return <span className={field.type === 'longtext' ? 'long' : undefined}>{s}</span>;
}

const QUICK: Record<Obj, string[]> = {
  contact: ['first_name', 'last_name', 'email', 'phone', 'job_title', 'lifecycle_stage', 'lead_status'],
  company: ['name', 'domain', 'phone', 'industry', 'address'],
  deal: ['name', 'amount', 'pipeline_id', 'stage_id', 'close_date', 'deal_type'],
  task: ['title', 'task_type', 'due_at', 'priority', 'contact_id', 'company_id', 'deal_id', 'description'],
};
/** New record, linked to where you came from if that is given. */
export function CreatePanel({ object, start = {}, linkTo, onClose, onDone }: { object: Obj; start?: Json; linkTo?: { object: Obj; id: string }; onClose: () => void; onDone?: (id: string) => void }) {
  const { schema, save } = useApp(), [v, set] = useState<Json>(object === 'task' ? { task_type: 'todo', priority: 'normal', ...start } : object === 'deal' ? { pipeline_id: schema.pipelines[0]?.id, ...start } : start), [busy, setBusy] = useState(false), [all, setAll] = useState(false);
  const pipe = object === 'deal' ? schema.pipelines.find((p) => p.id === v.pipeline_id) ?? schema.pipelines[0] : undefined, word = pipe?.item ?? NAME[object];
  const fields = schema.fields[object].flatMap((f) => dealField(f, pipe) ?? []).filter((f) => !f.read_only && (QUICK[object].includes(f.key) || (['minutes', 'place'].includes(f.key) && v.task_type === 'meeting') || (all && !['minutes', 'place'].includes(f.key) && (!f.standard || !['status', 'snoozed_until', 'outcome', 'next_step', 'next_date', 'source_ref', 'asked', 'transcript', 'findings', 'skipped_at'].includes(f.key)))));
  return (
    <Panel title={`New ${word.toLowerCase()}`} onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault(); setBusy(true);
        const values = Object.fromEntries(schema.fields[object].filter((f) => v[f.key] != null && v[f.key] !== '').map((f) => [f.key, outgoing(f, v[f.key])]));
        const ops: Op[] = [{ op: 'create', object, ref: 'new', values }];
        if (linkTo) ops.push({ op: 'link', a: linkTo, b: { object, id: '$new' } });
        const r = await save(ops, `${word} added`);
        setBusy(false);
        if (r) { onClose(); onDone?.(r.results[0].id); }
      }}>
        {fields.map((f, i) => <FieldRow key={f.key} field={f}>{(id) => <Input id={id} autoFocus={i === 0} field={f} value={v[f.key]} row={v} onChange={(x) => set({ ...v, [f.key]: x, ...(f.type === 'pipeline' && { stage_id: null }) })} />}</FieldRow>)}
        {!all && <button type="button" className="link" onClick={() => setAll(true)}>Show all fields</button>}
        <footer><button className="main" disabled={busy}>Add</button><button type="button" onClick={onClose}>Cancel</button></footer>
      </form>
    </Panel>
  );
}
