import { useState } from 'react';
import { togglePin } from '../App';
import { type Json, type Obj, manage } from '../api';
import { type Field, MANY, NAME, PLURAL, go, hrefOf, low, useDebounced, useRead } from '../lib';
import { CreatePanel, Empty, Input, Panel, Problem, Value, outgoing, useApp } from '../ui';
import { FilterBuilder, type Group, countRules, filterFields, toFilter } from './Filter';
import { SaveFile } from './SaveFile';
import { SegmentPanel } from './Segments';
import { Pages } from './Tasks';

type Sort = { field: string; dir: 'asc' | 'desc' };
type Def = { columns: string[]; frozen: number; sort: Sort[]; group: Group };
const COLUMNS: Record<Obj, string[]> = {
  contact: ['email', 'phone', 'company', 'job_title', 'lifecycle_stage', 'last_activity_at'], company: ['domain', 'phone', 'industry', 'contacts', 'deals', 'last_activity_at'],
  deal: ['amount', 'stage_id', 'close_date', 'company', 'contact', 'deal_type'], task: ['due_at', 'status'],
};
const none = (): Group => ({ all: true, rules: [] });

export function TablePage({ object, query, views }: { object: Obj; query: URLSearchParams; views: Json[] }) {
  const { schema, save, attempt } = useApp(), view = views.find((v) => v.id === query.get('view')), base: Def = { columns: COLUMNS[object], frozen: 1, sort: [], group: none() };
  const seg = schema.segments.find((s) => s.id === query.get('segment')), linked = query.get('linked'), start: Def = { ...base, ...(view?.definition.screen ?? {}), ...(linked && { group: { all: true, rules: [{ field: `linked:${linked}`, op: 'eq', value: query.get('id'), title: 'the record you came from' }] } }) };
  const [def, setDef] = useState<Def | null>(null), d = def ?? start, [q, setQ] = useState(''), dq = useDebounced(q), [offset, setOffset] = useState(0);
  const [panel, setPanel] = useState<'filter' | 'columns' | 'save' | 'file' | 'new' | 'segment' | null>(null), [edit, setEdit] = useState<{ id: string; key: string; v: any } | null>(null), [picked, setPicked] = useState<string[]>([]);
  const change = (n: Partial<Def>) => { setDef({ ...d, ...n }); setOffset(0); };
  const sort = d.sort, own = toFilter(d.group), filter = seg ? { and: [{ segment: seg.id }, own] } : own, { data, error } = useRead('list', { object, q: dq, filter, sort, limit: 50, offset });
  const extras: Record<string, Field> = Object.fromEntries([['company', NAME.company], ['contact', NAME.contact], ['contacts', MANY.contact], ['deals', `Open ${low('deal', true)}`]].map(([key, label]) => [key, { key, label, type: 'extra', options: [], standard: true, read_only: true }]));
  const all = [...schema.fields[object], ...filterFields(object, []).filter((f) => f.type !== 'linked').map((f) => ({ ...f, read_only: true })), ...(object === 'company' ? [extras.contacts, extras.deals] : object === 'deal' ? [extras.company, extras.contact] : [extras.company])];
  const cols = d.columns.map((k) => all.find((f) => f.key === k)).filter(Boolean) as Field[], titleKey = object === 'contact' ? 'first_name' : 'name', n = countRules(d.group);
  const by = (k: string, add: boolean) => {
    const cur = sort.find((s) => s.field === k), next: Sort[] = cur ? (cur.dir === 'asc' ? [{ field: k, dir: 'desc' }] : []) : [{ field: k, dir: 'asc' }];
    change({ sort: add ? [...sort.filter((s) => s.field !== k), ...next] : next });
  };
  const head = (k: string, label: string) => {
    const s = sort.findIndex((x) => x.field === k), dir = sort[s]?.dir;
    return <button onClick={(e) => by(k, e.shiftKey)} title="Click to sort. Hold Shift to add another column to the sort.">{label}{dir && <span aria-hidden> {dir === 'asc' ? '↑' : '↓'}{sort.length > 1 && s + 1}</span>}</button>;
  };
  const aria = (k: string) => (sort[0]?.field === k ? (sort[0].dir === 'asc' ? 'ascending' : 'descending') : undefined) as 'ascending' | undefined;
  const store = async () => {
    const f = all.find((x) => x.key === edit!.key)!, row = data.rows.find((r: Json) => r.id === edit!.id), out = outgoing(f, edit!.v);
    if (JSON.stringify(out ?? null) === JSON.stringify(row?.[f.key] ?? null) || (await save([{ op: 'update', object, id: edit!.id, values: { [f.key]: out } }]))) setEdit(null);
  };
  const title = MANY[object];
  return (
    <>
      <header className="page"><h1>{seg?.name ?? title}</h1>{object === 'deal' && <a className="button" href="#/deals">Board</a>}<button className="main" onClick={() => setPanel('new')}>New {low(object)}</button></header>
      {seg && <p className="crumb"><a href="#/segments">Segments</a> · {seg.kind === 'active' ? 'updates itself from its rules' : 'a fixed list you add to by hand'}</p>}
      <div className="tabs" role="group" aria-label="Saved views"><button aria-pressed={!view && !seg} onClick={() => { setDef(null); go(`#/${PLURAL[object]}${object === 'deal' ? '?as=table' : ''}`); }}>All {low(object, true)}</button>
        {views.map((v) => <button key={v.id} aria-pressed={v.id === view?.id} onClick={() => go(`#/${PLURAL[object]}?view=${v.id}`)}>{v.name}</button>)}</div>
      <div className="tools">
        <input type="search" placeholder={`Search ${low(object, true)}`} aria-label={`Search ${low(object, true)}`} value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
        <button aria-expanded={panel === 'filter'} onClick={() => setPanel(panel === 'filter' ? null : 'filter')}>Filter{n > 0 && ` (${n})`}</button>
        <button onClick={() => setPanel('columns')}>Columns</button><button onClick={() => setPanel('save')}>Save view</button>
        {object !== 'task' && <button disabled={!data} onClick={() => setPanel('file')}>Save to file</button>}
        {view && <button onClick={() => void attempt(togglePin(view), view.pinned ? 'Unpinned' : 'Pinned to the menu')}>{view.pinned ? 'Unpin' : 'Pin'}</button>}
        {picked.length > 0 && object !== 'task' && <select aria-label="Add to segment" value="" onChange={async (e) => { const to = e.target.value; if (to === 'new') setPanel('segment'); else if (await save([{ op: 'segment_add', id: to, records: picked }], `Added to ${e.target.selectedOptions[0].text}`)) setPicked([]); }}><option value="">Add {picked.length} to a segment</option>{schema.segments.filter((s) => s.object === object && s.kind === 'static').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}<option value="new">New segment…</option></select>}
        {picked.length > 0 && seg?.kind === 'static' && <button onClick={async () => { if (await save([{ op: 'segment_remove', id: seg.id, records: picked }], `Taken out of ${seg.name}`)) setPicked([]); }}>Take {picked.length} out</button>}
        {picked.length > 0 && <button onClick={async () => { if (await save(picked.map((id) => ({ op: 'archive', object, id })), `${picked.length} archived`)) setPicked([]); }}>Archive {picked.length}</button>}
      </div>
      {panel === 'filter' && <FilterBuilder object={object} group={d.group} set={(group) => change({ group })} />}
      <Problem text={error} />
      {data && <div className="scroll"><table className="grid">
        <thead><tr><th className="fix sel"><input type="checkbox" aria-label="Select all on this page" checked={data.rows.length > 0 && data.rows.every((r: Json) => picked.includes(r.id))} onChange={(e) => setPicked(e.target.checked ? data.rows.map((r: Json) => r.id) : [])} /></th>
          <th className={d.frozen ? 'fix name' : 'name'} aria-sort={aria(titleKey)}>{head(titleKey, 'Name')}</th>{cols.map((f) => <th key={f.key} aria-sort={aria(f.key)}>{f.type === 'extra' ? f.label : head(f.key, f.label)}</th>)}</tr></thead>
        <tbody>{data.rows.map((r: Json) => (
          <tr key={r.id}><td className="fix sel"><input type="checkbox" aria-label={`Select ${r.title_}`} checked={picked.includes(r.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))} /></td>
            <th scope="row" className={d.frozen ? 'fix name' : 'name'}><a href={hrefOf(object, r.id)}>{r.title_}</a></th>
            {cols.map((f) => {
              const x = r.links_[f.key], can = !f.read_only && f.type !== 'record';
              if (edit?.id === r.id && edit!.key === f.key) return <td key={f.key} className="editing"><form onSubmit={(e) => { e.preventDefault(); void store(); }} onKeyDown={(e) => e.key === 'Escape' && setEdit(null)}><Input field={f} value={edit!.v} row={r} autoFocus onChange={(v) => setEdit({ ...edit!, v })} /><button className="main">Save</button><button type="button" onClick={() => setEdit(null)}>Cancel</button></form></td>;
              return <td key={f.key} className={can ? 'can' : undefined} tabIndex={can ? 0 : undefined} title={can ? 'Double-click or press Enter to edit' : undefined}
                onDoubleClick={() => can && setEdit({ id: r.id, key: f.key, v: r[f.key] })} onKeyDown={(e) => { if (can && e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); setEdit({ id: r.id, key: f.key, v: r[f.key] }); } }}>
                {f.type === 'extra' ? (x && typeof x === 'object' ? <a href={hrefOf(x.object, x.id)}>{x.title}</a> : x ?? '') : <Value field={f} value={r[f.key]} row={r} />}</td>;
            })}</tr>))}</tbody>
      </table></div>}
      {data && !data.total && <Empty>{n || dq ? 'Nothing matches.' : `No ${low(object, true)} yet.`}</Empty>}
      {data && <Pages total={data.total} offset={offset} size={50} set={setOffset} />}
      {panel === 'segment' && <SegmentPanel start={{ object, kind: 'static', records: picked }} onClose={() => setPanel(null)} onDone={() => setPicked([])} />}
      {panel === 'new' && <CreatePanel object={object} onClose={() => setPanel(null)} onDone={(id) => go(hrefOf(object, id))} />}
      {panel === 'file' && data && <SaveFile object={object} name={seg?.name ?? view?.name ?? title} columns={cols} query={{ q: dq, filter, sort }} picked={picked} total={data.total} onClose={() => setPanel(null)} />}
      {panel === 'columns' && <Panel title="Columns" onClose={() => setPanel(null)}>
        <label className="check"><input type="checkbox" checked={!!d.frozen} onChange={(e) => change({ frozen: e.target.checked ? 1 : 0 })} /> Keep the name in sight when scrolling sideways</label>
        <h3>Shown, in this order</h3>
        <ol className="order">{cols.map((f, i) => <li key={f.key}>{f.label} <span><button aria-label={`Move ${f.label} up`} disabled={!i} onClick={() => { const c = [...d.columns]; c.splice(i, 1); c.splice(i - 1, 0, f.key); change({ columns: c }); }}>Up</button>
          <button onClick={() => change({ columns: d.columns.filter((k) => k !== f.key) })}>Hide</button></span></li>)}</ol>
        <h3>Hidden</h3><ul className="order">{all.filter((f) => !d.columns.includes(f.key) && ![titleKey, 'last_name'].includes(f.key)).map((f) => <li key={f.key}>{f.label} <button onClick={() => change({ columns: [...d.columns, f.key] })}>Show</button></li>)}</ul>
      </Panel>}
      {panel === 'save' && <SaveView name={view?.name ?? ''} onClose={() => setPanel(null)} onDelete={view && (async () => { await attempt(manage('delete_view', { id: view.id }), 'View deleted'); setPanel(null); go(`#/${PLURAL[object]}`); })}
        onSave={async (name, pinned) => { const r = await attempt(manage('save_view', { object, name, pinned, definition: { filter, sort, screen: d } }), 'View saved'); if (r) { setPanel(null); go(`#/${PLURAL[object]}?view=${r.id}`); } }} pinned={view?.pinned ?? false} />}
    </>
  );
}

function SaveView({ name: first, pinned: p0, onSave, onDelete, onClose }: { name: string; pinned: boolean; onSave: (name: string, pinned: boolean) => void; onDelete?: () => void; onClose: () => void }) {
  const [name, set] = useState(first), [pinned, setPinned] = useState(p0);
  return (
    <Panel title="Save view" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); onSave(name.trim(), pinned); }}>
        <p>Keeps the filter, the sorting and the columns under a name.</p>
        <div className="field"><label htmlFor="vn">Name</label><input id="vn" autoFocus required value={name} onChange={(e) => set(e.target.value)} /></div>
        <label className="check"><input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} /> Pin it to the menu</label>
        <footer><button className="main">Save</button>{onDelete && <button type="button" onClick={onDelete}>Delete “{first}”</button>}</footer>
      </form>
    </Panel>
  );
}
