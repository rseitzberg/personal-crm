import { useState } from 'react';
import { type Json, type Obj, type Op, decide, undo } from '../api';
import { type Field, OBJ, day, hrefOf, low, show, useRead, when } from '../lib';
import { Preview } from './Emails';
import { StepList, triggerText } from './Workflows';
import { Totals } from './Import';
import { SendBack } from './News';
import { By, Empty, FieldRow, Panel, Problem, useApp } from '../ui';

const WAITS: Record<string, string> = { merge: 'merges records', delete: 'removes something', big_batch: 'a big batch', loop: 'repeats itself', looks_wrong: 'looks wrong', details: 'changes details', notes: 'adds notes', tasks: 'changes tasks', links: 'changes links', structure: 'changes fields, pipelines, segments, workflows or emails', automation: 'starts a workflow', send: 'approves an email', public: 'opens a page to the public' };
const HIDE = new Set(['id', 'created_at', 'updated_at', 'created_by', 'archived_at', 'merged_into', 'custom', 'stage_since', 'closed_at', 'completed_at', 'source_agent', 'source_ref', 'currency', 'change_id', 'seq', 'recorded_at', 'actor', 'actor_kind', 'data', 'retracted_at', 'position', 'standard', 'read_only', 'owner_id', 'assigned_to', 'active_since', 'trigger', 'steps', 'why', 'again', 'people', 'segments', 'state', 'approved_at', 'bot_id', 'record_id', 'consent_log', 'skipped_at']);
const WORD: Record<string, string> = { workflows: 'workflow', emails: 'email', templates: 'email template', booking_pages: 'booking page', relations: 'relation', dates: 'date', links: 'link', fields: 'field', pipelines: 'pipeline', stages: 'stage', activities: 'timeline entry', segments: 'segment', segment_members: 'segment member', follows: 'bot following a record' };

/** What one row of the database looked like before and after, in words. */
function Row({ r }: { r: Json }) {
  const { schema } = useApp(), obj = OBJ[r.tbl] as Obj | undefined, b = { ...r.before, ...r.before?.custom }, a = { ...r.after, ...r.after?.custom };
  const name = r.title ?? a.title ?? a.name ?? a.label ?? ([a.first_name, a.last_name].filter(Boolean).join(' ') || a.email || a.subject || a.kind || '');
  const verb = !r.before ? 'Add' : !r.after ? 'Remove' : a.merged_into && !b.merged_into ? 'Merge away' : a.archived_at && !b.archived_at ? 'Archive' : !a.archived_at && b.archived_at ? 'Bring back' : 'Change';
  const say = (k: string, v: any) => { const f = obj && schema.fields[obj].find((x: Field) => x.key === k); return v == null || v === '' || (Array.isArray(v) && !v.length) ? '' : f ? show(f, v, schema) || (f.type === 'record' ? 'linked' : String(v)) : typeof v === 'object' ? JSON.stringify(v) : String(v); };
  // when details were last confirmed only needs saying when that is all that changed
  const keys = ['Remove', 'Archive', 'Merge away'].includes(verb) || r.tbl === 'links' ? [] : [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !HIDE.has(k) && k !== 'confirmed_at' && (r.before || !['name', 'title', 'first_name', 'last_name', 'label'].includes(k)) && JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null) && (say(k, a[k]) || say(k, b[k])));
  return (
    <li><b>{verb} {obj ? low(obj) : WORD[r.tbl] ?? 'record'}</b> {obj && r.before ? <a href={hrefOf(obj, r.id)}>{name}</a> : name}
      {!keys.length && verb === 'Change' && a.confirmed_at !== b.confirmed_at && <>: details confirmed {day(a.confirmed_at)}</>}
      {keys.length > 0 && <dl className="diff">{keys.map((k) => <div key={k}><dt>{(obj && schema.fields[obj].find((f) => f.key === k)?.label) ?? k.replaceAll('_', ' ')}</dt><dd>{r.before && <><del>{say(k, b[k]) || 'empty'}</del> </>}<ins>{say(k, a[k]) || 'empty'}</ins></dd></div>)}</dl>}
      {r.tbl === 'workflows' && verb !== 'Archive' && <><p>{triggerText(a, schema)}{a.again ? ', every time' : ''}.</p><StepList steps={a.steps} object={a.object} /></>}</li>);
}

function Change({ id, open }: { id: string; open: boolean }) {
  const { data: c, error } = useRead('change', { id }), { attempt, say } = useApp(), [all, setAll] = useState(open), [editing, setEditing] = useState(false), [note, setNote] = useState(''), [back, setBack] = useState(false), [busy, setBusy] = useState(false);
  if (!c) return <li className="change"><Problem text={error} /></li>;
  const waiting = ['pending', 'failed'].includes(c.status), rows = (c.rows as Json[]).filter((r) => r.tbl !== 'segment_members' && (r.tbl !== 'links' || c.rows.length < 6)), shown = all ? rows : rows.slice(0, 4);
  const act = async (ok: boolean, ops: Op[] | null = null) => {
    setBusy(true); const r = await attempt(decide(id, ok, note || null, ops)); setBusy(false);
    if (r) say(r.status === 'failed' ? `It could not be saved: ${r.reason}` : ok ? 'Approved and saved' : 'Rejected', r.status === 'failed' ? { bad: true } : ok ? { undo: id } : {});
    setEditing(false);
  };
  return (
    <li className="change">
      <p><By who={c.by} kind={c.by_kind} /> <small>{when(c.created_at)}{c.asked_by && ` · says it is for ${c.asked_by}`}{c.edited && ' · edited by you'}</small>
        {c.waits_for.map((w: string) => <span key={w} className="tag">{WAITS[w] ?? w}</span>)}{!waiting && <span className="tag">{c.status === 'applied' ? 'saved' : c.status}</span>}</p>
      {c.guard && <p className="notice">{c.guard}</p>}{c.reason && <p className="long">{c.reason}</p>}{c.status === 'failed' && <Problem text={`Saving failed: ${c.note}`} />}{c.status === 'rejected' && c.note && <p>Your note: {c.note}</p>}
      {c.answers && <p><a href={`#/review/${c.answers}`}>Answers what you sent back</a></p>}
      {c.feedback && <p>You sent back: {c.feedback} <small>{c.answered_by ? <a href={`#/review/${c.answered_by}`}>See what it changed</a> : c.feedback_reply ? `It answered: ${c.feedback_reply}` : c.feedback_done_at ? 'Answered' : 'Not answered yet'}</small></p>}
      {c.import?.rows_processed != null && <><p><b>Import: {c.import.name}</b></p><Totals s={c.import} waiting={waiting} /></>}
      <ul className="rows">{shown.map((r, i) => <Row key={i} r={r} />)}</ul>
      {waiting && (c.ops as Op[]).filter((o) => o.op === 'approve_email').map((o, i) => {
        // an email made in the same change does not exist yet, so take it from what would be added
        const n = (c.ops as Op[]).filter((x) => x.op === 'create_email').findIndex((x) => x.ref && `$${x.ref}` === o.id), made = n >= 0 ? (c.rows as Json[]).filter((r) => r.tbl === 'emails' && !r.before)[n]?.after : null;
        return <Preview key={i} of={made ? { subject: made.subject, body: made.body, to: made.people, segments: made.segments } : { id: o.id }} />; })}
      {rows.length > shown.length && <button className="link" onClick={() => setAll(true)}>{c.import && rows.length >= 200 ? 'Show the first 200' : `Show all ${rows.length}`}</button>}
      {waiting && <div className="actions"><button className="main" disabled={busy} onClick={() => void act(true)}>Approve</button><button disabled={busy} onClick={() => void act(false)}>Reject</button>{!c.import && <button disabled={busy} onClick={() => setEditing(true)}>Edit first</button>}
        <input aria-label="Note to the bot" placeholder="Note to the bot (optional)" value={note} onChange={(e) => setNote(e.target.value)} /></div>}
      {c.status === 'applied' && !c.undoes && <div className="actions"><button onClick={() => void attempt(undo(id), 'Undone')}>Undo</button>{c.by_kind === 'bot' && <button onClick={() => setBack(true)}>Send back</button>}</div>}
      {back && <SendBack change={c} onClose={() => setBack(false)} />}
      {editing && <EditOps ops={c.ops} onClose={() => setEditing(false)} onSave={(ops) => void act(true, ops)} />}
    </li>
  );
}

function EditOps({ ops, onSave, onClose }: { ops: Op[]; onSave: (o: Op[]) => void; onClose: () => void }) {
  const [v, set] = useState(ops);
  const put = (i: number, op: Op | null) => set(op ? v.map((x, j) => (j === i ? op : x)) : v.filter((_, j) => j !== i));
  return (
    <Panel title="Edit, then approve" onClose={onClose} wide>
      <form onSubmit={(e) => { e.preventDefault(); onSave(v); }}>
        {v.map((op, i) => (
          <fieldset key={i}><legend>{op.op.replaceAll('_', ' ')} {op.object ?? ''}</legend>
            {op.values ? Object.entries(op.values as Json).map(([k, x]) => <FieldRow key={k} field={{ label: k.replaceAll('_', ' ') }}>{(id) => String(x ?? '').length > 60 ? <textarea id={id} rows={3} value={String(x ?? '')} onChange={(e) => put(i, { ...op, values: { ...op.values, [k]: e.target.value } })} /> : <input id={id} value={Array.isArray(x) ? x.join(', ') : String(x ?? '')} onChange={(e) => put(i, { ...op, values: { ...op.values, [k]: Array.isArray(x) ? e.target.value.split(/,\s*/) : e.target.value } })} />}</FieldRow>)
              : typeof op.text === 'string' ? <FieldRow field={{ label: 'Text' }}>{(id) => <textarea id={id} rows={4} value={op.text} onChange={(e) => put(i, { ...op, text: e.target.value })} />}</FieldRow> : null}
            {!op.ref && v.length > 1 && <button type="button" className="link" onClick={() => put(i, null)}>Leave this step out</button>}
          </fieldset>))}
        <footer><button className="main">Approve these</button><button type="button" onClick={onClose}>Cancel</button></footer>
      </form>
    </Panel>
  );
}

export function Review({ id }: { id?: string }) {
  const [tab, setTab] = useState('open'), { data, error } = useRead<Json[]>(id ? null : 'changes', tab === 'open' ? { status: 'open', limit: 50 } : tab === 'bots' ? { by_kind: 'bot', limit: 50 } : { limit: 50 });
  const { data: dups } = useRead<Json[]>(tab === 'dups' && !id ? 'duplicates' : null);
  if (id) return <><p className="crumb"><a href="#/review">Review</a></p><h1>One change</h1><ul className="changes"><Change id={id} open /></ul></>;
  return (
    <>
      <header className="page"><h1>Review</h1></header>
      <div className="tabs" role="group" aria-label="Show">{[['open', 'Waiting for you'], ['bots', 'From bots'], ['all', 'Everything'], ['dups', 'Possible duplicates']].map(([k, n]) => <button key={k} aria-pressed={k === tab} onClick={() => setTab(k)}>{n}</button>)}</div>
      <Problem text={error} />
      {tab === 'dups' ? <><ul className="plain">{dups?.map((d) => <li key={d.a.id + d.b.id}><a href={hrefOf(d.object, d.a.id)}>{d.a.title}</a> and <a href={hrefOf(d.object, d.b.id)}>{d.b.title}</a> <small>{d.why}</small></li>)}</ul>{dups && !dups.length && <Empty>No duplicates found.</Empty>}</>
        : <><ul className="changes">{data?.map((c) => <Change key={c.id} id={c.id} open={false} />)}</ul>{data && !data.length && <Empty>{tab === 'open' ? 'Nothing is waiting for you.' : 'Nothing yet.'}</Empty>}</>}
    </>
  );
}
