import { useState } from 'react';
import type { Json, Obj } from '../api';
import { MANY, PLURAL, low, useDebounced, useRead } from '../lib';
import { By, Empty, FieldRow, Panel, Problem, useApp } from '../ui';
import { FilterBuilder, type Group, countRules, fromFilter, toFilter } from './Filter';

export function Segments() {
  const { data, error } = useRead<Json[]>('segments'), { save } = useApp(), [edit, setEdit] = useState<Json | null>(null);
  return (
    <>
      <header className="page"><h1>Segments</h1><button className="main" onClick={() => setEdit({})}>New segment</button></header>
      <p>Saved groups of {low('contact', true)}, {low('company', true)} or {low('deal', true)}. Some update themselves from rules; others hold only what you put in.</p>
      <Problem text={error} />
      <ul className="order">{data?.map((s) => (
        <li key={s.id}><span><a href={`#/${PLURAL[s.object as Obj]}?segment=${s.id}`}>{s.name}</a>
          <small>{s.member_count} {low(s.object, s.member_count !== 1)}, {s.kind === 'active' ? 'updates itself' : 'fixed list'}</small></span>
          <span><button aria-label={`Edit ${s.name}`} onClick={() => setEdit(s)}>Edit</button><button aria-label={`Archive ${s.name}`} onClick={() => void save([{ op: 'archive_segment', id: s.id }], 'Segment archived. The records stay.')}>Archive</button></span></li>))}</ul>
      {data && !data.length && <Empty>No segments yet.</Empty>}
      {edit && <SegmentPanel start={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

/** Makes a segment, or changes one that has an id. Shows who matches while you build it. */
export function SegmentPanel({ start, onClose, onDone }: { start: Json; onClose: () => void; onDone?: () => void }) {
  const { save } = useApp(), [name, setName] = useState(start.name ?? ''), [object, setObject] = useState<Obj>(start.object ?? 'contact'), [kind, setKind] = useState<string>(start.kind ?? 'active');
  const first = start.filter ? fromFilter(start.filter) : { all: true, rules: [] }, [group, setGroup] = useState<Group>(first ?? { all: true, rules: [] });
  const filter = toFilter(group), n = countRules(group), given = start.records as string[] | undefined, rules = !given && !(start.id && kind === 'static');
  const { data, error } = useRead(useDebounced(rules && n > 0 ? 'segment_preview' : null), { object, filter: useDebounced(filter) });
  return (
    <Panel title={start.id ? start.name : 'New segment'} onClose={onClose} wide>
      <form onSubmit={async (e) => {
        e.preventDefault();
        const op = start.id ? { op: 'update_segment', id: start.id, name, ...(rules && first && { filter }) } : { op: 'create_segment', name, object, kind, ...(given ? { records: given } : n > 0 && { filter }) };
        if (await save([op], start.id ? 'Segment saved' : 'Segment made')) { onDone?.(); onClose(); }
      }}>
        <FieldRow field={{ label: 'Name' }}>{(i) => <input id={i} autoFocus required value={name} onChange={(e) => setName(e.target.value)} />}</FieldRow>
        {!start.id && !given && <>
          <FieldRow field={{ label: 'Group of' }}>{(i) => <select id={i} value={object} onChange={(e) => { setObject(e.target.value as Obj); setGroup({ all: true, rules: [] }); }}>{(['contact', 'company', 'deal'] as Obj[]).map((o) => <option key={o} value={o}>{MANY[o]}</option>)}</select>}</FieldRow>
          <label className="check"><input type="radio" name="kind" checked={kind === 'active'} onChange={() => setKind('active')} /> Updates itself: whoever matches the rules is in it</label>
          <label className="check"><input type="radio" name="kind" checked={kind === 'static'} onChange={() => setKind('static')} /> Fixed list: starts with today's matches, or empty, and you change it by hand</label></>}
        {given && <p>Starts with the {given.length} you ticked.</p>}
        {rules && (first ? <><h3>Rules</h3><FilterBuilder object={object} group={group} set={setGroup} /></> : <p className="notice">A bot wrote rules that can't be shown here. They keep working, and you can still rename the segment.</p>)}
        <Problem text={error} />
        {rules && n > 0 && data && <div role="status"><p><b>{data.total} {data.total === 1 ? 'match' : 'matches'} now</b></p><ul className="plain">{data.rows.map((r: Json) => <li key={r.id}>{r.title_}</li>)}</ul></div>}
        {start.created_by && <p><small>Made by <By who={start.created_by} kind="owner" /></small></p>}
        <footer><button className="main" disabled={kind === 'active' && rules && !!first && !n}>Save</button><button type="button" onClick={onClose}>Cancel</button></footer>
      </form>
    </Panel>
  );
}
