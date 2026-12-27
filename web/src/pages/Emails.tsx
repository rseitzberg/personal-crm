import { X } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Json, Op } from '../api';
import { go, hrefOf, low, useDebounced, useRead, when } from '../lib';
import { By, Empty, FieldRow, Panel, Problem, RecordPicker, useApp } from '../ui';

const WHY: Record<string, string> = { no_address: 'no email address', opted_out: 'set to no group emails', same_address: 'same address as someone else in it' };
const STATE: Record<string, string> = { waiting: 'Not sent yet', sent: 'Sent', skipped: 'Skipped' };
const sum = (e: Json) => [...e.to.map((x: Json) => x.title), ...e.segments.map((s: Json) => s.name)];
/** A subject as a title: fields as their fallback, or their name. */
const plain = (s: string) => s.replace(/\{\{\s*([a-z0-9_.]+)\s*(?:\|([^{}]*))?\}\}/g, (_, k: string, or?: string) => or?.trim() || `(${k.replace(/[._]/g, ' ')})`) || 'No subject';
/** Opens the owner's own mail app with everything filled in. */
const mailto = (p: Json) => `mailto:${encodeURIComponent(p.address)}?subject=${encodeURIComponent(p.subject)}&body=${encodeURIComponent(p.body.replace(/\r?\n/g, '\r\n'))}`;

export function Emails({ id }: { id?: string }) {
  if (id === 'templates') return <Templates />;
  if (id) return <One id={id} />;
  return <List />;
}
const Tabs = ({ at }: { at: string }) => <div className="tabs">{[['emails', 'Emails'], ['emails/templates', 'Templates']].map(([h, n]) => <a key={h} className="button" href={`#/${h}`} aria-current={at === h ? 'page' : undefined}>{n}</a>)}</div>;

function List() {
  const { data, error } = useRead<Json[]>('emails'), [adding, setAdding] = useState(false);
  return (
    <>
      <header className="page"><h1>Emails</h1><button className="main" onClick={() => setAdding(true)}>New email</button></header>
      <Tabs at="emails" />
      <p>Write to one person or a whole segment. Bots can prepare an email, but only you can approve it. The CRM doesn't send by itself yet: you send each one from your own mail app.</p>
      <Problem text={error} />
      <ul className="order">{data?.map((e) => (
        <li key={e.id}><span><a href={`#/emails/${e.id}`}>{plain(e.subject)}</a><span className="tag">{e.state === 'draft' ? 'Draft' : e.counts.waiting ? 'Approved' : 'Finished'}</span>
          <small>{sum(e).slice(0, 3).join(', ') || 'Nobody chosen'}{sum(e).length > 3 && ` and ${sum(e).length - 3} more`}{e.state === 'ready' && `. ${e.counts.sent} sent, ${e.counts.waiting} to go`}</small></span></li>))}</ul>
      {data && !data.length && <Empty>No emails yet.</Empty>}
      {adding && <EmailPanel start={{}} onClose={() => setAdding(false)} />}
    </>
  );
}

function One({ id }: { id: string }) {
  const { data, error } = useRead<Json[]>('emails', { id }), { save } = useApp(), [edit, setEdit] = useState(false), e = data?.[0];
  if (!e) return <Problem text={data ? 'There is no such email.' : error} />;
  const draft = e.state === 'draft';
  return (
    <>
      <p className="crumb"><a href="#/emails">Emails</a></p>
      <header className="page"><h1>{plain(e.subject)} <span className="tag">{draft ? 'Draft' : e.counts.waiting ? 'Approved' : 'Finished'}</span></h1>
        {draft && <button onClick={() => setEdit(true)}>Edit</button>}<button onClick={async () => { if (await save([{ op: 'archive_email', id }], 'Email archived')) go('#/emails'); }}>Archive</button></header>
      <p><small>Written by <By who={e.created_by} kind="owner" />{e.approved_at && `, approved ${when(e.approved_at)}`}</small></p>
      {draft ? <><Preview of={{ id }} />
        <footer className="actions"><button className="main" onClick={() => void save([{ op: 'approve_email', id }], 'Approved. Now send each one from your mail app.')}>Approve</button></footer>
        <p><small>Approving fixes who gets it and the exact text for each. Nothing is sent by that.</small></p></>
        : <><p>{e.counts.sent} sent, {e.counts.waiting} to go{e.counts.skipped > 0 && `, ${e.counts.skipped} skipped`}.</p>
          <ul className="changes">{e.people.map((p: Json) => <Person key={p.contact_id} p={p} id={id} />)}</ul></>}
      {edit && <EmailPanel start={{ ...e, to: e.to, segments: e.segments.map((s: Json) => s.id) }} onClose={() => setEdit(false)} />}
    </>
  );
}

function Person({ p, id }: { p: Json; id: string }) {
  const { save, attempt } = useApp(), mark = (skip: boolean) => void save([{ op: 'mark_sent', id, contact: p.contact_id, ...(skip && { skip }) }], skip ? 'Skipped' : 'Marked as sent and added to the timeline');
  return (
    <li className="change"><p><a href={hrefOf('contact', p.contact_id)}>{p.title}</a> <small>{p.address}</small> <span className="tag">{STATE[p.state]}</span></p>
      <details open={p.state === 'waiting'}><summary>{p.subject}</summary><p className="long">{p.body}</p></details>
      {p.state === 'waiting' && <div className="actions"><a className="button main" href={mailto(p)}>Open in mail app</a><button onClick={() => void attempt(navigator.clipboard.writeText(p.body), 'Copied')}>Copy text</button><button onClick={() => mark(false)}>I sent it</button><button onClick={() => mark(true)}>Skip</button></div>}</li>
  );
}

/** Who gets it, what the first few read, and who is left out. Of a saved email, or of one being written. */
export function Preview({ of }: { of: Json }) {
  const args = useDebounced(of, 400), { data, error } = useRead('email_preview', { ...args, limit: 3 });
  if (!data) return <Problem text={error} />;
  return (
    <section className="preview"><h2>Preview</h2><Problem text={error} />
      <p role="status"><b>Goes to {data.total} {low('contact', data.total !== 1)}</b></p>
      {data.people.map((p: Json) => <article key={p.contact_id} className="change"><p><small>To {p.title}, {p.address}</small></p><p><b>{p.subject || 'No subject'}</b></p><p className="long">{p.body}</p></article>)}
      {data.total > data.people.length && <p><small>And {data.total - data.people.length} more.</small></p>}
      {data.left_out_total > 0 && <details><summary>{data.left_out_total} left out</summary><ul className="plain">{data.left_out.map((p: Json) => <li key={p.contact_id}><a href={hrefOf('contact', p.contact_id)}>{p.title}</a> <small>{WHY[p.why]}</small></li>)}</ul></details>}
    </section>
  );
}

/** A text with a list of fields to drop in where the cursor is. */
function Text({ value, set, label, rows }: { value: string; set: (v: string) => void; label: string; rows?: number }) {
  const { schema } = useApp(), ref = useRef<any>(null);
  const add = (k: string) => { const at = ref.current?.selectionStart ?? value.length; set(`${value.slice(0, at)}{{${k}}}${value.slice(ref.current?.selectionEnd ?? at)}`); ref.current?.focus(); };
  const names = (o: 'contact' | 'company') => schema.fields[o].filter((f) => f.type !== 'record' && f.type !== 'list').map((f) => <option key={f.key} value={o === 'contact' ? f.key : `company.${f.key}`}>{f.label}</option>);
  return (
    <>
      <FieldRow field={{ label }}>{(i) => rows ? <textarea id={i} ref={ref} rows={rows} value={value} onChange={(e) => set(e.target.value)} /> : <input id={i} ref={ref} value={value} onChange={(e) => set(e.target.value)} />}</FieldRow>
      <select aria-label={`Add a field to the ${label.toLowerCase()}`} value="" onChange={(e) => add(e.target.value)}><option value="">Add a field…</option><optgroup label="Of the person">{names('contact')}</optgroup><optgroup label={`Of their ${low('company')}`}>{names('company')}</optgroup></select>
    </>
  );
}

export function EmailPanel({ start, onClose }: { start: Json; onClose: () => void }) {
  const { schema, save } = useApp(), { data: templates } = useRead<Json[]>('templates');
  const [subject, setSubject] = useState<string>(start.subject ?? ''), [body, setBody] = useState<string>(start.body ?? ''), [to, setTo] = useState<{ id: string; title: string }[]>(start.to ?? []), [segs, setSegs] = useState<string[]>(start.segments ?? []);
  const [more, setMore] = useState<Json>({ preview_text: start.preview_text ?? '', sender_name: start.sender_name ?? '', reply_to: start.reply_to ?? '' }), groups = schema.segments.filter((s) => s.object === 'contact');
  const what = { subject, body, to: to.map((x) => x.id), segments: segs };
  return (
    <Panel title={start.id ? 'Edit email' : 'New email'} onClose={onClose} wide>
      <form onSubmit={async (e) => {
        e.preventDefault(); const all = { ...what, ...Object.fromEntries(Object.entries(more).map(([k, v]) => [k, v || null])) };
        const r = await save([start.id ? { op: 'update_email', id: start.id, ...all } : { op: 'create_email', ...all }] as Op[], start.id ? 'Email saved' : 'Draft saved');
        if (r) { onClose(); if (!start.id) go(`#/emails/${r.results[0].id}`); }
      }}>
        {!!templates?.length && <FieldRow field={{ label: 'Start from a template' }}>{(i) => <select id={i} value="" onChange={(e) => { const t = templates.find((x) => x.id === e.target.value); if (t) { setSubject(t.subject); setBody(t.body); } }}><option value="">Choose</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>}</FieldRow>}
        <h3>To</h3>
        <ul className="plain">{to.map((x) => <li key={x.id} className="picked"><span>{x.title}</span><button type="button" className="icon" aria-label={`Remove ${x.title}`} onClick={() => setTo(to.filter((y) => y.id !== x.id))}><X size={16} /></button></li>)}</ul>
        <RecordPicker object="contact" onPick={(x) => { if (x && !to.some((y) => y.id === x.id)) setTo([...to, x]); }} />
        {groups.length > 0 && <fieldset><legend>Segments</legend>{groups.map((s) => <label key={s.id} className="check"><input type="checkbox" checked={segs.includes(s.id)} onChange={(e) => setSegs(e.target.checked ? [...segs, s.id] : segs.filter((y) => y !== s.id))} /> {s.name}</label>)}</fieldset>}
        <Text label="Subject" value={subject} set={setSubject} /><Text label="Text" rows={9} value={body} set={setBody} />
        <p><small>For someone without a value, write a fallback: {'{{first_name|there}}'}.</small></p>
        <details><summary>For when the CRM can send</summary>{[['preview_text', 'Preview text'], ['sender_name', 'Sender name'], ['reply_to', 'Replies go to']].map(([k, n]) => <FieldRow key={k} field={{ label: n }}>{(i) => <input id={i} type={k === 'reply_to' ? 'email' : 'text'} value={more[k]} onChange={(e) => setMore({ ...more, [k]: e.target.value })} />}</FieldRow>)}</details>
        <Preview of={what} />
        <footer><button className="main">Save draft</button><button type="button" onClick={onClose}>Cancel</button></footer>
      </form>
    </Panel>
  );
}

function Templates() {
  const { data, error } = useRead<Json[]>('templates'), { save } = useApp(), [edit, setEdit] = useState<Json | null>(null);
  return (
    <>
      <header className="page"><h1>Templates</h1><button className="main" onClick={() => setEdit({})}>New template</button></header>
      <Tabs at="emails/templates" />
      <p>Texts to start an email from. You and your bots can both use them.</p>
      <Problem text={error} />
      <ul className="order">{data?.map((t) => <li key={t.id}><span>{t.name}<small>{t.subject}</small></span><span><button aria-label={`Edit ${t.name}`} onClick={() => setEdit(t)}>Edit</button><button aria-label={`Archive ${t.name}`} onClick={() => void save([{ op: 'archive_template', id: t.id }], 'Template archived')}>Archive</button></span></li>)}</ul>
      {data && !data.length && <Empty>No templates yet.</Empty>}
      {edit && <TemplatePanel start={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

function TemplatePanel({ start, onClose }: { start: Json; onClose: () => void }) {
  const { save } = useApp(), [name, setName] = useState<string>(start.name ?? ''), [subject, setSubject] = useState<string>(start.subject ?? ''), [body, setBody] = useState<string>(start.body ?? '');
  return (
    <Panel title={start.id ? start.name : 'New template'} onClose={onClose} wide>
      <form onSubmit={async (e) => { e.preventDefault(); if (await save([start.id ? { op: 'update_template', id: start.id, name, subject, body } : { op: 'create_template', name, subject, body }], 'Template saved')) onClose(); }}>
        <FieldRow field={{ label: 'Name' }}>{(i) => <input id={i} autoFocus required value={name} onChange={(e) => setName(e.target.value)} />}</FieldRow>
        <Text label="Subject" value={subject} set={setSubject} /><Text label="Text" rows={9} value={body} set={setBody} />
        <footer><button className="main">Save</button><button type="button" onClick={onClose}>Cancel</button></footer>
      </form>
    </Panel>
  );
}
