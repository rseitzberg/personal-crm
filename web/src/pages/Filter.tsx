import { X } from 'lucide-react';
import type { Json, Obj } from '../api';
import { type Field, low } from '../lib';
import { Input, RecordPicker, StagePick, useApp } from '../ui';

export type Group = { all: boolean; rules: (Rule | Group)[] };
export type Rule = { field: string; op: string; value?: any; title?: string };
const isGroup = (r: Rule | Group): r is Group => 'rules' in r;
const TEXT = [['contains', 'contains'], ['eq', 'is'], ['neq', 'is not'], ['starts', 'starts with'], ['not_contains', 'does not contain']];
const NUM = [['eq', 'is'], ['neq', 'is not'], ['gt', 'is more than'], ['gte', 'is at least'], ['lt', 'is less than'], ['lte', 'is at most']];
const DATE = [['today', 'is today'], ['eq', 'is on'], ['lt', 'is before'], ['gt', 'is after'], ['past', 'has passed'], ['future', 'is still to come'], ['within_last_days', 'in the last (days)'], ['within_next_days', 'in the next (days)'], ['older_than_days', 'longer ago than (days)']];
const EMPTY = [['empty', 'is empty'], ['not_empty', 'has a value']];
const NONE = new Set(['empty', 'not_empty', 'today', 'past', 'future']);
const opsFor = (t: string) => (t === 'linked' || t === 'segment' ? [['eq', 'is']] : [...(['number', 'currency'].includes(t) ? NUM : ['date', 'datetime'].includes(t) ? DATE : ['enum', 'user', 'pipeline', 'stage', 'record', 'boolean'].includes(t) ? NUM.slice(0, 2) : TEXT), ...EMPTY]);

const extra = (key: string, label: string, type: string): Field => ({ key, label, type, options: [], standard: true, read_only: false });
export function filterFields(object: Obj, fields: Field[]): Field[] {
  const linked = (['contact', 'company', 'deal'] as Obj[]).filter((o) => o !== object && object !== 'task').map((o) => extra(`linked:${o}`, `Linked ${low(o)}`, 'linked'));
  const segment = { ...extra('segment:', 'Segment', 'segment') };
  return [...fields, ...linked, ...(object === 'task' ? [] : [segment]), extra('created_at', 'Added on', 'datetime'), extra('updated_at', 'Last changed', 'datetime'), ...(object === 'task' ? [] : [extra('last_activity_at', 'Last contacted', 'datetime')])];
}
const ready = (r: Rule) => NONE.has(r.op) || (r.value != null && r.value !== '');
/** The screen's groups as the database's filter. Unfinished rows are left out. */
export function toFilter(g: Group): Json {
  const parts = g.rules.filter((r) => isGroup(r) || ready(r)).map((r) => (isGroup(r) ? toFilter(r) : r.field === 'segment:' ? { segment: r.value } : r.field.startsWith('linked:') ? { linked: r.field.slice(7), id: r.value } : { field: r.field, op: r.op, ...(NONE.has(r.op) ? {} : { value: r.value }) }))
    .filter((p) => Object.keys(p).length);
  return parts.length ? { [g.all ? 'and' : 'or']: parts } : {};
}
export const countRules = (g: Group): number => g.rules.reduce((n, r) => n + (isGroup(r) ? countRules(r) : ready(r) ? 1 : 0), 0);

export function FilterBuilder({ object, group, set, inner }: { object: Obj; group: Group; set: (g: Group) => void; inner?: boolean }) {
  const { schema } = useApp(), fields = filterFields(object, schema.fields[object]);
  const put = (i: number, r: Rule | Group | null) => set({ ...group, rules: r ? group.rules.map((x, j) => (j === i ? r : x)) : group.rules.filter((_, j) => j !== i) });
  const blank = (): Rule => ({ field: fields[0].key, op: opsFor(fields[0].type)[0][0] });
  return (
    <div className={inner ? 'filter inner' : 'filter'}>
      <label>Match <select value={group.all ? 'all' : 'any'} onChange={(e) => set({ ...group, all: e.target.value === 'all' })}><option value="all">all of these</option><option value="any">any of these</option></select></label>
      {group.rules.map((r, i) => {
        if (isGroup(r)) return <div key={i} className="rule"><FilterBuilder object={object} group={r} set={(g) => put(i, g)} inner /><button type="button" className="icon" aria-label="Remove group" onClick={() => put(i, null)}><X size={16} /></button></div>;
        const f = fields.find((x) => x.key === r.field) ?? fields[0], days = r.op.endsWith('_days');
        return (
          <div key={i} className="rule">
            <select aria-label="Field" value={r.field} onChange={(e) => { const n = fields.find((x) => x.key === e.target.value)!; put(i, { field: n.key, op: opsFor(n.type)[0][0] }); }}>{fields.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
            <select aria-label="Comparison" value={r.op} onChange={(e) => put(i, { ...r, op: e.target.value, value: e.target.value.endsWith('_days') !== days ? undefined : r.value })}>{opsFor(f.type).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            {!NONE.has(r.op) && (f.type === 'segment' ? <select aria-label="Segment" value={r.value ?? ''} onChange={(e) => put(i, { ...r, value: e.target.value })}><option value="">Choose</option>{schema.segments.filter((s) => s.object === object).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select> : f.type === 'linked' ? <RecordPicker object={f.key.slice(7) as Obj} value={r.value} title={r.title} onPick={(x) => put(i, { ...r, value: x?.id, title: x?.title })} />
              : f.type === 'stage' ? <StagePick aria-label={f.label} value={r.value} onChange={(v) => put(i, { ...r, value: v })} /> : <Input field={{ ...f, type: days ? 'number' : f.type === 'datetime' ? 'date' : ['longtext', 'email', 'phone', 'url', 'list'].includes(f.type) ? 'text' : f.type }} value={r.value} onChange={(v) => put(i, { ...r, value: v })} />)}
            <button type="button" className="icon" aria-label="Remove rule" onClick={() => put(i, null)}><X size={16} /></button>
          </div>);
      })}
      <div className="actions"><button type="button" onClick={() => set({ ...group, rules: [...group.rules, blank()] })}>Add rule</button>
        {!inner && <button type="button" onClick={() => set({ ...group, rules: [...group.rules, { all: !group.all, rules: [blank()] }] })}>Add group</button>}</div>
    </div>
  );
}

/** A saved filter back as groups and rules, or null if a bot wrote one these rows cannot show. */
export function fromFilter(f: Json): Group | null {
  if (f.and || f.or) {
    const rules = ((f.and ?? f.or) as Json[]).map((x) => (x.and || x.or ? fromFilter(x) : one(x)));
    return rules.some((r) => !r) ? null : { all: !!f.and, rules: rules as (Rule | Group)[] };
  }
  const r = one(f); return r && { all: true, rules: [r] };
}
const one = (x: Json): Rule | null => (x.segment ? { field: 'segment:', op: 'eq', value: x.segment } : x.linked && x.id ? { field: `linked:${x.linked}`, op: 'eq', value: x.id } : x.field && !Array.isArray(x.value) ? { field: x.field, op: x.op ?? 'eq', value: x.value } : null);
