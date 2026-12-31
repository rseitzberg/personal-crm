import { useState } from 'react';
import { type Json, type Obj, api, manage } from '../api';
import { type Field, PLURAL, low, MANY, NAME, type Names, type Pipeline, day, useRead, when } from '../lib';
import { Empty, FieldRow, Panel, useApp } from '../ui';
import { Security } from './Security';

const TYPES = [['text', 'Text'], ['longtext', 'Long text'], ['number', 'Number'], ['currency', 'Money'], ['date', 'Date'], ['enum', 'Dropdown'], ['boolean', 'Yes or no'], ['email', 'Email'], ['phone', 'Phone'], ['url', 'Web address']];
const TABS = [['fields', 'Fields'], ['pipelines', 'Pipelines'], ['bots', 'Bots'], ['general', 'General'], ['security', 'Security']];

export function Settings({ tab = 'fields' }: { tab?: string }) {
  return (
    <>
      <header className="page"><h1>Settings</h1>{!api().demo && <button onClick={async () => { await api().signOut!(); location.reload(); }}>Sign out</button>}</header>
      <nav className="tabs" aria-label="Settings">{TABS.filter(([k]) => k !== 'security' || !api().demo).map(([k, n]) => <a key={k} className="button" href={`#/settings/${k}`} aria-current={k === tab ? 'page' : undefined}>{n}</a>)}</nav>
      {tab === 'pipelines' ? <Pipelines /> : tab === 'bots' ? <Bots /> : tab === 'general' ? <><General /><Names key={JSON.stringify(MANY)} /></> : tab === 'security' && !api().demo ? <Security /> : <Fields />}
    </>
  );
}

function Fields() {
  const { schema } = useApp(), [obj, setObj] = useState<Obj>('contact'), [edit, setEdit] = useState<Field | 'new' | null>(null);
  return (
    <section>
      <p>Bots can add fields too. Built-in fields can be renamed but not removed.</p>
      <div className="tools"><select aria-label="Fields of" value={obj} onChange={(e) => setObj(e.target.value as Obj)}>{(Object.keys(NAME) as Obj[]).map((o) => <option key={o} value={o}>{NAME[o]} fields</option>)}</select><button className="main" onClick={() => setEdit('new')}>New field</button></div>
      <ul className="order">{schema.fields[obj].map((f) => <li key={f.key}><span>{f.label} <small>{TYPES.find(([k]) => k === f.type)?.[1] ?? ''}{!f.standard && ', custom'}</small></span><button aria-label={`Edit ${f.label}`} onClick={() => setEdit(f)}>Edit</button></li>)}</ul>
      {edit && <FieldPanel object={obj} f={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </section>
  );
}
function FieldPanel({ object, f, onClose }: { object: Obj; f: Field | null; onClose: () => void }) {
  const { save } = useApp(), [label, setLabel] = useState(f?.label ?? ''), [type, setType] = useState(f?.type ?? 'text'), [opts, setOpts] = useState(f?.options.map((o) => o.label).join('\n') ?? '');
  const locked = f && ['status', 'task_type', 'outcome', 'priority'].includes(f.key) && f.standard;
  // an option keeps its stored value when only its name on screen changes nothing else
  const options = () => opts.split('\n').map((s) => s.trim()).filter(Boolean).map((l) => f?.options.find((o) => o.label === l) ?? l);
  return (
    <Panel title={f ? f.label : `New ${low(object)} field`} onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault(); const withOpts = type === 'enum' && !locked && { options: options() };
        if (await save([f ? { op: 'update_field', object, key: f.key, label, ...withOpts } : { op: 'create_field', object, label, type, ...withOpts }], f ? 'Field saved' : 'Field added')) onClose();
      }}>
        <FieldRow field={{ label: 'Name' }}>{(i) => <input id={i} autoFocus required value={label} onChange={(e) => setLabel(e.target.value)} />}</FieldRow>
        {!f && <FieldRow field={{ label: 'Kind' }}>{(i) => <select id={i} value={type} onChange={(e) => setType(e.target.value)}>{TYPES.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select>}</FieldRow>}
        {type === 'enum' && !locked && <FieldRow field={{ label: 'Options, one per line' }}>{(i) => <textarea id={i} rows={6} value={opts} onChange={(e) => setOpts(e.target.value)} />}</FieldRow>}
        <footer><button className="main">Save</button>{f && !f.standard && <button type="button" onClick={async () => { if (await save([{ op: 'archive_field', object, key: f.key }], 'Field archived. Its values are kept.')) onClose(); }}>Archive</button>}</footer>
      </form>
    </Panel>
  );
}

function Pipelines() {
  const { schema, save } = useApp(), [name, setName] = useState(''), [sales, setSales] = useState(true);
  return (
    <section>
      {schema.pipelines.map((p) => <PipelineBox key={p.id} p={p} />)}
      <form className="tools" onSubmit={async (e) => { e.preventDefault(); if (await save([{ op: 'create_pipeline', name, sales }], 'Pipeline added')) { setName(''); setSales(true); } }}><input aria-label="Name of the new pipeline" placeholder="New pipeline" required value={name} onChange={(e) => setName(e.target.value)} /><label className="check"><input type="checkbox" checked={sales} onChange={(e) => setSales(e.target.checked)} /> For sales</label><button>Add pipeline</button></form>
    </section>
  );
}
function PipelineBox({ p }: { p: Pipeline }) {
  const { save } = useApp(), [add, setAdd] = useState('');
  const rename = (op: string, id: string, old: string) => (e: React.FocusEvent<HTMLInputElement>) => { const v = e.target.value.trim(); if (v && v !== old) void save([{ op, id, name: v }], 'Renamed'); else e.target.value = old; };
  const swap = (i: number) => { const ids = p.stages.map((s) => s.id); [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; void save([{ op: 'update_pipeline', id: p.id, stage_order: ids }], 'Moved'); };
  return (
    <div className="box">
      <div className="tools"><input key={p.name} aria-label="Pipeline name" defaultValue={p.name} onBlur={rename('update_pipeline', p.id, p.name)} /><button onClick={() => void save([{ op: 'archive_pipeline', id: p.id }], 'Pipeline archived')}>Archive</button></div>
      <div className="tools"><label className="check"><input type="checkbox" checked={p.sales} onChange={(e) => void save([{ op: 'update_pipeline', id: p.id, sales: e.target.checked }], 'Saved')} /> For sales: count its money, and what is won and lost</label>
        <label>One of them is called <input key={p.item} maxLength={30} placeholder={NAME.deal} aria-label={`What one thing in ${p.name} is called`} defaultValue={p.item ?? ''} onBlur={(e) => { const v = e.target.value.trim(); if (v !== (p.item ?? '')) void save([{ op: 'update_pipeline', id: p.id, item: v }], 'Saved'); }} /></label></div>
      <ol className="order">{p.stages.map((s, i) => <li key={s.id}><input key={s.name} aria-label={`Stage ${i + 1}`} defaultValue={s.name} onBlur={rename('update_stage', s.id, s.name)} />
        <span>{s.kind !== 'open' && <small>{s.kind === 'won' ? (p.sales ? 'Won stage' : 'Ends well') : p.sales ? 'Lost stage' : 'Ends without a result'}</small>}<button aria-label={`Move ${s.name} up`} disabled={!i} onClick={() => swap(i)}>Up</button><button aria-label={`Archive ${s.name}`} onClick={() => void save([{ op: 'archive_stage', id: s.id }], 'Stage archived')}>Archive</button></span></li>)}</ol>
      <form className="tools" onSubmit={async (e) => { e.preventDefault(); if (await save([{ op: 'create_stage', pipeline_id: p.id, name: add }], 'Stage added')) setAdd(''); }}><input aria-label={`New stage in ${p.name}`} placeholder="New stage" required value={add} onChange={(e) => setAdd(e.target.value)} /><button>Add stage</button></form>
    </div>
  );
}

const CLASSES = [['details', 'Details of records'], ['notes', 'Notes, calls, emails and meetings'], ['tasks', 'Tasks'], ['links', 'Links between records'], ['structure', 'New fields, pipelines, stages, segments, workflow drafts, email drafts and closed booking pages']];
function Bots() {
  const { data } = useRead<Json[]>('bots'), { attempt, schema } = useApp(), [name, setName] = useState(''), [readOnly, setRO] = useState(false), [key, setKey] = useState<{ name: string; key: string } | null>(null), [copied, setCopied] = useState(false);
  return (
    <>
      <section><h2>What bots may do without asking</h2>
        {CLASSES.map(([k, n]) => <label key={k} className="check"><input type="checkbox" checked={schema.approval[k] === 'auto'} onChange={(e) => void attempt(manage('set', { key: 'approval', value: { ...schema.approval, [k]: e.target.checked ? 'auto' : 'ask' } }), 'Saved')} /> {n}</label>)}
        <p><label>Ask me when a bot adds more than <input className="tiny" type="number" min={0} max={1000} key={schema.bulk_limit} defaultValue={schema.bulk_limit} onBlur={(e) => Number(e.target.value) !== schema.bulk_limit && void attempt(manage('set', { key: 'bulk_limit', value: Number(e.target.value) }), 'Saved')} /> records in an hour</label></p>
        <p>Deleting, merging and starting a workflow always wait for you. A bot that repeats itself or keeps failing is stopped, and Home says why.</p></section>
      <section><h2>Bots with a key</h2>
        <ul className="order">{data?.map((b) => <li key={b.id}><span>{b.name} <small>{b.revoked_at ? `turned off ${day(b.revoked_at)}` : b.paused_at ? `stopped ${when(b.paused_at)}. ${b.paused_why}` : `${b.can_write ? 'reads and writes' : 'only reads'}, ${b.last_used_at ? `last used ${when(b.last_used_at)}` : 'never used'}, ${b.lookups_today} requests today`}</small></span>
          {b.paused_at && !b.revoked_at && <button onClick={() => void attempt(manage('resume_bot', { id: b.id }), `${b.name} can go on`)}>Let it go on</button>}{!b.revoked_at && <button onClick={() => void attempt(manage('revoke_bot', { id: b.id }), `${b.name} can no longer get in`)}>Turn off</button>}</li>)}</ul>
        {data && !data.length && <Empty>No bots yet.</Empty>}
        <form className="tools" onSubmit={async (e) => { e.preventDefault(); const r = await attempt(manage('add_bot', { name: name.trim(), can_write: !readOnly })); if (r) { setKey({ name, key: r.key }); setName(''); setCopied(false); } }}>
          <input aria-label="Name of the bot" placeholder="Name of the bot" required value={name} onChange={(e) => setName(e.target.value)} /><label className="check"><input type="checkbox" checked={readOnly} onChange={(e) => setRO(e.target.checked)} /> Only read</label><button>Make a key</button></form></section>
      {key && <Panel title={`Key for ${key.name}`} onClose={() => setKey(null)}><p>Copy it now. It is shown only once. Anyone who has it can use the CRM as this bot, so don't paste it in a chat.</p><p><code className="key">{key.key}</code></p>
        <footer><button className="main" onClick={() => navigator.clipboard.writeText(key.key).then(() => setCopied(true), () => setCopied(false))}>{copied ? 'Copied' : 'Copy'}</button><button onClick={() => setKey(null)}>Done</button></footer></Panel>}
    </>
  );
}

/** What things are called on screen. */
function Names() {
  const { schema, attempt } = useApp(), names = schema.names ?? {}, [v, set] = useState<Names>(Object.fromEntries((Object.keys(PLURAL) as Obj[]).map((o) => [o, { one: NAME[o], many: MANY[o] }])));
  return (
    <section><h2>What things are called</h2><p>Changes the words on your screens only. Bots keep using the plain names and see yours beside them.</p>
      <form onSubmit={(e) => { e.preventDefault(); void attempt(manage('set', { key: 'names', value: v }), 'Saved'); }}>
        {(Object.keys(PLURAL) as Obj[]).map((o) => <p key={o} className="actions">{(['one', 'many'] as const).map((k) => <input key={k} required maxLength={30} aria-label={`${o}, ${k === 'one' ? 'one of them' : 'more than one'}`} value={v[o]![k]} onChange={(e) => set({ ...v, [o]: { ...v[o]!, [k]: e.target.value } })} />)}</p>)}
        <div className="actions"><button>Save names</button>{Object.keys(names).length > 0 && <button type="button" onClick={() => void attempt(manage('set', { key: 'names', value: {} }), 'Back to the plain names')}>Use the plain names</button>}</div></form></section>
  );
}

// a line without a colon gets no number, which is refused with the reason
const parseNumbers = (text: string) => text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const i = l.indexOf(':'); return { name: (i < 0 ? l : l.slice(0, i)).trim(), number: i < 0 ? '' : l.slice(i + 1).trim() }; });
function General() {
  const { schema, attempt } = useApp(), set = (key: string, old: string) => (e: React.FocusEvent<HTMLInputElement>) => { const v = e.target.value.trim(); if (v !== old) void attempt(manage('set', { key, value: v }), 'Saved').then((r) => { if (!r) e.target.value = old; }); };
  const numbers = schema.call_numbers.map((n) => `${n.name}: ${n.number}`).join('\n');
  return (
    <section>
      <FieldRow field={{ label: 'Time zone' }}>{(i) => <><input id={i} list="tz" defaultValue={schema.timezone} onBlur={set('timezone', schema.timezone)} /><datalist id="tz">{Intl.supportedValuesOf('timeZone').map((z) => <option key={z} value={z} />)}</datalist></>}</FieldRow>
      <FieldRow field={{ label: 'Ask me to check details after this many days' }}>{(i) => <input id={i} className="tiny" type="number" min={1} max={3650} key={schema.check_days} defaultValue={schema.check_days} onBlur={(e) => Number(e.target.value) !== schema.check_days && void attempt(manage('set', { key: 'check_days', value: Number(e.target.value) }), 'Saved').then((r) => { if (!r) e.target.value = String(schema.check_days); })} />}</FieldRow>
      <FieldRow field={{ label: 'Currency for new amounts' }}>{(i) => <input id={i} maxLength={3} defaultValue={schema.currency} onBlur={set('currency', schema.currency)} />}</FieldRow>
      <FieldRow field={{ label: 'Numbers you call from, one per line as name: number. Put this phone\u2019s own number first.' }}>{(i) => <textarea id={i} rows={3} key={numbers} defaultValue={numbers} onBlur={(e) => e.target.value.trim() !== numbers && void attempt(manage('set', { key: 'call_numbers', value: parseNumbers(e.target.value) }), 'Saved')} />}</FieldRow>
    </section>
  );
}
