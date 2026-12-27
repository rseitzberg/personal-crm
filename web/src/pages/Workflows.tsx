import { X } from 'lucide-react';
import { useState } from 'react';
import { type Json, type Obj, type Op, explain, tryOut } from '../api';
import { type Field, type Schema, MANY, NAME, go, hrefOf, a, low, show, useDebounced, useRead, when } from '../lib';
import { By, Empty, FieldRow, Input, Panel, Problem, StagePick, useApp } from '../ui';
import { FilterBuilder, type Group, countRules, fromFilter, toFilter } from './Filter';

const STATE: Record<string, string> = { draft: 'Draft', active: 'On', paused: 'Paused' };
const RUN: Record<string, string> = { running: 'under way', done: 'finished', failed: 'failed', stopped: 'stopped' };
const DO: [string, string][] = [['task', 'Make a task'], ['note', 'Add a note'], ['update', 'Change a field'], ['add_to_segment', 'Add to a segment'], ['remove_from_segment', 'Take out of a segment'], ['wait', 'Wait'], ['if', 'Only if, otherwise'], ['hand_off', 'Hand over to a bot']];

/** A step in one line. */
export function stepText(s: Json, schema: Schema, object: Obj): string {
  const its = s.on && s.on !== object ? ` of the ${low(s.on)}` : '', seg = schema.segments.find((x) => x.id === s.segment)?.name ?? s.segment;
  switch (s.do) {
    case 'task': return `Make a task: ${s.title}${s.due_in_days ? `, due in ${s.due_in_days} ${Number(s.due_in_days) === 1 ? 'day' : 'days'}` : ''}`;
    case 'note': return `Add a note: ${s.text}`;
    case 'update': return Object.entries(s.values as Json).map(([k, v]) => { const f = schema.fields[(s.on ?? object) as Obj].find((x) => x.key === k); return `Set ${f?.label ?? k}${its} to ${f ? show(f, v, schema) || v : v}`; }).join(', ');
    case 'add_to_segment': return `Add ${its ? `the ${low(s.on)} ` : ''}to ${seg}`;
    case 'remove_from_segment': return `Take ${its ? `the ${low(s.on)} ` : ''}out of ${seg}`;
    case 'wait': return `Wait ${[[s.days, 'day'], [s.hours, 'hour'], [s.minutes, 'minute']].filter(([n]) => Number(n)).map(([n, w]) => `${n} ${w}${Number(n) === 1 ? '' : 's'}`).join(' ')}`;
    case 'hand_off': return `Hand over to ${s.to ?? 'the first bot that asks'}: ${s.message}`;
    default: return 'Only if';
  }
}
export function triggerText(w: Json, schema: Schema): string {
  const t = w.trigger, one = low(w.object as Obj), f = schema.fields[w.object as Obj].find((x) => x.key === t.field), only = t.filter && Object.keys(t.filter).length ? ' and matches the rules' : '';
  return t.on === 'added' ? `When a new ${one} is added${only}` : t.on === 'changed' ? `When ${f?.label ?? t.field} of ${a(w.object)} changes${only}` : `When ${a(w.object)} starts to match the rules`;
}
export function StepList({ steps, object }: { steps: Json[]; object: Obj }) {
  const { schema } = useApp();
  return <ol className="steps">{steps.map((s, i) => <li key={i}>{s.do === 'if' ? <>If it matches the rules:<StepList steps={s.then ?? []} object={object} />{s.else?.length > 0 && <>Otherwise:<StepList steps={s.else} object={object} /></>}</> : stepText(s, schema, object)}</li>)}</ol>;
}

export function Workflows({ id }: { id?: string }) {
  const { data, error } = useRead<Json[]>('workflows', id ? { id } : {}), { schema } = useApp(), [adding, setAdding] = useState(false);
  if (id) return data ? data[0] ? <One w={data[0]} /> : <Problem text="There is no such workflow." /> : <Problem text={error} />;
  return (
    <>
      <header className="page"><h1>Workflows</h1><button className="main" onClick={() => setAdding(true)}>New workflow</button></header>
      <p>When something happens, the CRM does the next steps by itself. Bots can prepare a workflow, but only you can start it.</p>
      <Problem text={error} />
      <ul className="order">{data?.map((w) => (
        <li key={w.id}><span><a href={`#/workflows/${w.id}`}>{w.name}</a><span className="tag">{STATE[w.state]}</span><small>{triggerText(w, schema)}. {w.counts.running} under way, {w.counts.done} finished{w.counts.failed > 0 && `, ${w.counts.failed} failed`}</small></span></li>))}</ul>
      {data && !data.length && <Empty>No workflows yet.</Empty>}
      {adding && <Editor start={{}} onClose={() => setAdding(false)} />}
    </>
  );
}

function One({ w }: { w: Json }) {
  const { schema, save } = useApp(), [panel, setPanel] = useState(''), on = w.state === 'active', one = w.object as Obj;
  return (
    <>
      <p className="crumb"><a href="#/workflows">Workflows</a></p>
      <header className="page"><h1>{w.name} <span className="tag">{STATE[w.state]}</span></h1>
        {on ? <button onClick={() => void save([{ op: 'pause_workflow', id: w.id }], 'Paused. Those under way wait.')}>Pause</button> : <button className="main" onClick={() => setPanel('start')}>Start</button>}
        <button onClick={() => setPanel('edit')}>Edit</button><button onClick={async () => { if (await save([{ op: 'archive_workflow', id: w.id }], 'Workflow archived')) go('#/workflows'); }}>Archive</button></header>
      {w.why && <p className="notice" role="alert"><b>It was paused.</b> {w.why}</p>}
      <p>{triggerText(w, schema)}{w.again ? ', every time' : ', once for each'}.</p>
      <StepList steps={w.steps} object={one} />
      <p><small>Made by <By who={w.created_by} kind="owner" />. Waiting steps run while the CRM is open or a bot is using it.</small></p>
      <section><h2>Who went through it</h2>
        <ul className="plain">{w.runs?.map((r: Json) => <li key={r.id}><a href={hrefOf(one, r.record?.id)}>{r.record?.title}</a> <small>{RUN[r.state]}, started {when(r.started_at)}</small>
          <ol className="steps">{r.log.map((l: Json, i: number) => <li key={i}>{DO.find(([k]) => k === l.step)?.[1] ?? l.step}: {l.change_id ? <a href={`#/review/${l.change_id}`}>{l.result}</a> : l.result}</li>)}</ol></li>)}</ul>
        {!w.runs?.length && <Empty>Nobody yet.</Empty>}</section>
      {panel === 'start' && <Start w={w} onClose={() => setPanel('')} />}{panel === 'edit' && <Editor start={w} onClose={() => setPanel('')} />}
    </>
  );
}

function Start({ w, onClose }: { w: Json; onClose: () => void }) {
  const { save } = useApp(), { data, error } = useRead('workflow_estimate', { object: w.object, trigger: w.trigger }), [existing, setExisting] = useState(false), n = data?.total ?? 0;
  return (
    <Panel title={`Start ${w.name}`} onClose={onClose}>
      <form onSubmit={async (e) => { e.preventDefault(); if (await save([{ op: 'start_workflow', id: w.id, existing }], 'Started')) onClose(); }}>
        <Problem text={error} />
        {data && <><p>{n} {n === 1 ? `${low(w.object)} matches` : `${low(w.object, true)} match`} right now{n > 0 && `, such as ${data.rows.slice(0, 3).map((r: Json) => r.title_).join(', ')}`}.</p>
          <label className="check"><input type="radio" name="who" checked={!existing} onChange={() => setExisting(false)} /> Only from now on</label>
          <label className="check"><input type="radio" name="who" checked={existing} disabled={!n} onChange={() => setExisting(true)} /> Also for the {n} that match now</label></>}
        <p><small>If more than 100 set it off within an hour, it pauses itself and Home tells you.</small></p>
        <footer><button className="main" disabled={!data}>Start</button><button type="button" onClick={onClose}>Cancel</button></footer>
      </form>
    </Panel>
  );
}

// ------------------------------------------------------------------ the editor
const blank = (kind: string): Json => (kind === 'task' ? { do: 'task', title: '', task_type: 'todo' } : kind === 'note' ? { do: 'note', text: '' } : kind === 'update' ? { do: 'update', values: {} } : kind === 'wait' ? { do: 'wait', days: 1 } : kind === 'if' ? { do: 'if', group: { all: true, rules: [] }, then: [], else: [] } : kind === 'hand_off' ? { do: 'hand_off', message: '' } : { do: kind, segment: '' });
/** Steps as the screen holds them: a branch keeps its rules as rows until it is saved. */
const load = (steps: Json[]): Json[] => steps.map((s) => (s.do === 'if' ? { ...s, group: fromFilter(s.filter) ?? s.filter, then: load(s.then ?? []), else: load(s.else ?? []) } : s));
const store = (steps: Json[]): Json[] => steps.map(({ group, ...s }) => (s.do === 'if' ? { ...s, filter: group.rules ? toFilter(group) : group, then: store(s.then), else: store(s.else) } : s));

function Editor({ start, onClose }: { start: Json; onClose: () => void }) {
  const { save } = useApp(), t = start.trigger ?? { on: 'added' }, given = t.filter ? fromFilter(t.filter) : { all: true, rules: [] };
  const [name, setName] = useState<string>(start.name ?? ''), [object, setObject] = useState<Obj>(start.object ?? 'contact'), [on, setOn] = useState<string>(t.on), [field, setField] = useState<string>(t.field ?? ''), [again, setAgain] = useState<boolean>(start.again ?? false);
  const [group, setGroup] = useState<Group>(given ?? { all: true, rules: [] }), [steps, setSteps] = useState<Json[]>(load(start.steps ?? [])), [error, setError] = useState('');
  const { schema } = useApp(), fields = schema.fields[object], trigger = { on, ...(on === 'changed' && { field }), filter: given ? toFilter(group) : t.filter };
  const { data } = useRead(useDebounced(given && countRules(group) > 0 ? 'workflow_estimate' : null), { object, trigger: useDebounced(trigger) });
  const pickObject = (o: Obj) => { setObject(o); setGroup({ all: true, rules: [] }); setField(''); setSteps([]); };
  return (
    <Panel title={start.id ? start.name : 'New workflow'} onClose={onClose} wide>
      <form onSubmit={async (e) => {
        e.preventDefault(); const what = { name, trigger, steps: store(steps), again }, active = start.state === 'active';
        const ops: Op[] = start.id ? [...(active ? [{ op: 'pause_workflow', id: start.id }] : []), { op: 'update_workflow', id: start.id, ...what }, ...(active ? [{ op: 'start_workflow', id: start.id }] : [])] : [{ op: 'create_workflow', object, ...what }];
        try { await tryOut(ops); setError(''); } catch (x) { return setError(explain(x)); }
        const r = await save(ops, start.id ? 'Workflow saved' : 'Workflow made. Start it when you are ready.'); if (r) { onClose(); if (!start.id) go(`#/workflows/${r.results[0].id}`); }
      }}>
        <FieldRow field={{ label: 'Name' }}>{(i) => <input id={i} autoFocus required value={name} onChange={(e) => setName(e.target.value)} />}</FieldRow>
        <h3>When</h3>
        {!start.id && <FieldRow field={{ label: 'It is about' }}>{(i) => <select id={i} value={object} onChange={(e) => pickObject(e.target.value as Obj)}>{(Object.keys(NAME) as Obj[]).map((o) => <option key={o} value={o}>{MANY[o]}</option>)}</select>}</FieldRow>}
        <FieldRow field={{ label: 'It starts when' }}>{(i) => <select id={i} value={on} onChange={(e) => setOn(e.target.value)}><option value="added">a new {low(object)} is added</option><option value="changed">a field changes</option><option value="matches">{a(object)} starts to match the rules</option></select>}</FieldRow>
        {on === 'changed' && <FieldRow field={{ label: 'Field that changes' }}>{(i) => <select id={i} required value={field} onChange={(e) => setField(e.target.value)}><option value="">Choose</option>{fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select>}</FieldRow>}
        <p><small>{on === 'matches' ? 'Rules' : 'Only if (optional). To wait for one value, such as a stage, add a rule for it.'}</small></p>
        {given ? <FilterBuilder object={object} group={group} set={setGroup} /> : <p className="notice">A bot wrote rules that can't be shown here. They keep working.</p>}
        {data && <p role="status"><small>{data.total} match now.</small></p>}
        <label className="check"><input type="checkbox" checked={again} onChange={(e) => setAgain(e.target.checked)} /> Every time, not just once for each {low(object)}</label>
        <h3>Then</h3>
        <Steps steps={steps} set={setSteps} object={object} />
        <p><small>Texts can use fields: {'{{first_name}}'}, {'{{company.name}}'}, or {'{{first_name|there}}'} if it may be empty.</small></p>
        <Problem text={error} />
        <footer><button className="main" disabled={!steps.length}>Save</button><button type="button" onClick={onClose}>Cancel</button></footer>
      </form>
    </Panel>
  );
}

function Steps({ steps, set, object }: { steps: Json[]; set: (s: Json[]) => void; object: Obj }) {
  const put = (i: number, s: Json) => set(steps.map((x, j) => (j === i ? s : x))), swap = (i: number) => { const n = [...steps]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; set(n); };
  return (
    <div>
      {steps.map((s, i) => (
        <fieldset key={i}><legend>{i + 1}. {DO.find(([k]) => k === s.do)?.[1]}</legend>
          <Step s={s} put={(x) => put(i, x)} object={object} />
          <div className="actions">{i > 0 && <button type="button" onClick={() => swap(i)}>Move up</button>}<button type="button" className="icon" aria-label={`Remove step ${i + 1}`} onClick={() => set(steps.filter((_, j) => j !== i))}><X size={16} /></button></div>
        </fieldset>))}
      <select aria-label="Add a step" value="" onChange={(e) => set([...steps, blank(e.target.value)])}><option value="">Add a step…</option>{DO.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>
    </div>
  );
}

function Step({ s, put, object }: { s: Json; put: (s: Json) => void; object: Obj }) {
  const { schema } = useApp(), { data: bots } = useRead<Json[]>(s.do === 'hand_off' ? 'bots' : null), on = (s.on ?? object) as Obj;
  const text = (k: string, label: string, required = false, long = false) => <FieldRow field={{ label }}>{(i) => long ? <textarea id={i} rows={3} required={required} value={s[k] ?? ''} onChange={(e) => put({ ...s, [k]: e.target.value })} /> : <input id={i} required={required} value={s[k] ?? ''} onChange={(e) => put({ ...s, [k]: e.target.value })} />}</FieldRow>;
  const num = (k: string, label: string) => <label>{label} <input className="tiny" type="number" min={0} value={s[k] ?? ''} onChange={(e) => put({ ...s, [k]: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>;
  const others = (['contact', 'company', 'deal'] as Obj[]).filter((o) => o !== object);
  const whose = <FieldRow field={{ label: 'Of' }}>{(i) => <select id={i} value={on} onChange={(e) => put({ do: s.do, ...(s.do === 'update' ? { values: {} } : { segment: '' }), ...(e.target.value !== object && { on: e.target.value }) })}><option value={object}>this {low(object)}</option>{others.map((o) => <option key={o} value={o}>its {low(o)}</option>)}</select>}</FieldRow>;
  switch (s.do) {
    case 'task': return <>{text('title', 'Title', true)}<FieldRow field={{ label: 'Type' }}>{(i) => <Input id={i} field={schema.fields.task.find((f) => f.key === 'task_type')!} value={s.task_type} onChange={(v) => put({ ...s, task_type: v })} />}</FieldRow><p>{num('due_in_days', 'Due in how many days')}</p>{text('suggested_script', 'Talking points (optional)', false, true)}</>;
    case 'note': return text('text', 'Text', true, true);
    case 'wait': return <p className="actions">{num('days', 'Days')}{num('hours', 'Hours')}</p>;
    case 'update': {
      const key = Object.keys(s.values)[0] ?? '', f = schema.fields[on].find((x) => x.key === key);
      return <>{whose}<FieldRow field={{ label: 'Field' }}>{(i) => <select id={i} required value={key} onChange={(e) => put({ ...s, values: e.target.value ? { [e.target.value]: null } : {} })}><option value="">Choose</option>{schema.fields[on].filter((x) => !x.read_only && x.type !== 'record').map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>}</FieldRow>
        {f && <FieldRow field={{ label: 'New value (empty clears it)' }}>{(i) => f.type === 'stage' ? <StagePick id={i} required value={s.values[key]} onChange={(v) => put({ ...s, values: { ...s.values, [key]: v } })} /> : <Input id={i} field={f as Field} value={s.values[key]} onChange={(v) => put({ ...s, values: { ...s.values, [key]: v } })} />}</FieldRow>}
        {Object.keys(s.values).length > 1 && <p><small>A bot made this step change more fields: {stepText({ ...s, values: Object.fromEntries(Object.entries(s.values).slice(1)) }, schema, object)}. Choosing another field drops them.</small></p>}</>;
    }
    case 'add_to_segment': case 'remove_from_segment': return <>{whose}<FieldRow field={{ label: 'Segment (a fixed list)' }}>{(i) => <select id={i} required value={s.segment} onChange={(e) => put({ ...s, segment: e.target.value })}><option value="">Choose</option>{schema.segments.filter((g) => g.object === on && g.kind === 'static').map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>}</FieldRow></>;
    case 'hand_off': return <><FieldRow field={{ label: 'Bot' }}>{(i) => <select id={i} value={s.to ?? ''} onChange={(e) => put({ ...s, to: e.target.value || undefined })}><option value="">The first one that asks</option>{bots?.filter((b) => !b.revoked_at).map((b) => <option key={b.id}>{b.name}</option>)}</select>}</FieldRow>{text('message', 'What it should do', true, true)}</>;
    case 'if': return <>{s.group.rules ? <FilterBuilder object={object} group={s.group} set={(g) => put({ ...s, group: g })} /> : <p className="notice">A bot wrote rules that can't be shown here. They keep working.</p>}
      <h3>If so</h3><Steps steps={s.then} set={(x) => put({ ...s, then: x })} object={object} /><h3>Otherwise</h3><Steps steps={s.else} set={(x) => put({ ...s, else: x })} object={object} /></>;
    default: return null;
  }
}
