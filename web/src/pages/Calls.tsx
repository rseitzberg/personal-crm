import { Phone } from 'lucide-react';
import { Fragment, useState } from 'react';
import type { Json, Obj } from '../api';
import { go, hrefOf, useRead, when } from '../lib';
import { By, Empty, FieldRow, Input, Problem, useApp } from '../ui';
import { matched } from '../words';
import { Timeline } from './Timeline';

const OPEN = { and: [{ field: 'task_type', value: 'call' }, { field: 'status', op: 'neq', value: 'completed' }] };
const PRIORITY: Record<string, number> = { high: 0, normal: 1, low: 2 };
export const tel = (phone: string) => `tel:${phone.replace(/[^\d+]/g, '')}`;
export const callHref = (id: string) => `#/calls/${id}`;
const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : []);
const textLines = (v?: string | null) => (v ?? '').split('\n').map((s) => s.trim()).filter(Boolean);

/** The calls to make: those with a time, then the queue. Skipping one sends it to the back. */
export function order(rows: Json[]) {
  const waiting = rows.filter((t) => t.status !== 'snoozed' || Date.parse(t.snoozed_until) <= Date.now());
  const timed = waiting.filter((t) => t.due_at).sort((a, b) => Date.parse(a.due_at) - Date.parse(b.due_at));
  const queue = waiting.filter((t) => !t.due_at).sort((a, b) => (PRIORITY[a.priority] ?? 1) - (PRIORITY[b.priority] ?? 1) || Date.parse(a.skipped_at ?? a.created_at) - Date.parse(b.skipped_at ?? b.created_at));
  // a time that has come goes first; otherwise the queue fills the wait
  const next = timed.find((t) => Date.parse(t.due_at) <= Date.now() + 15 * 60_000) ?? queue[0] ?? timed[0];
  return { timed, queue, next };
}

export function Calls() {
  const { save } = useApp(), { data, error } = useRead('list', { object: 'task', filter: OPEN, limit: 200, sort: [{ field: 'due_at' }] });
  if (!data) return <><h1>Calls</h1><Problem text={error} /></>;
  const { timed, queue, next } = order(data.rows);
  const row = (t: Json, queued: boolean) => (
    <li key={t.id} className="task">
      <div>
        <p><a href={callHref(t.id)}>{t.title}</a>{t.priority === 'high' && <span className="tag">High</span>}</p>
        <small>{[t.due_at && <span className={Date.parse(t.due_at) < Date.now() ? 'late' : undefined}>{when(t.due_at)}</span>, t.links_.company?.title, t.source_agent && <By who={t.source_agent} kind="bot" />]
          .filter(Boolean).map((x, i) => <Fragment key={i}>{i > 0 && ' · '}{x}</Fragment>)}</small>
        {t.reasoning && <p className="why">{t.reasoning}</p>}
      </div>
      {queued && queue.length > 1 && <button aria-label={`Skip: ${t.title}`} onClick={() => void save([{ op: 'update', object: 'task', id: t.id, values: { skipped_at: new Date().toISOString() } }], 'Moved to the back of the queue')}>Skip</button>}
      {t.links_.phone && <a className="button" href={tel(t.links_.phone)} aria-label={`Call ${t.links_.phone}`}><Phone size={16} aria-hidden /></a>}
    </li>);
  return (
    <div className="day">
      <header className="page"><h1>Calls</h1>{next && <a className="button main" href={callHref(next.id)}>Next call</a>}</header>
      {next && <p className="sub">Next: {next.title}{next.due_at && `, ${when(next.due_at)}`}</p>}
      <h2>At a set time</h2>
      <ul className="tasks">{timed.map((t) => row(t, false))}</ul>
      {!timed.length && <Empty>No calls at a set time.</Empty>}
      <h2>In the queue</h2>
      <ul className="tasks">{queue.map((t) => row(t, true))}</ul>
      {!queue.length && <Empty>The queue is empty.</Empty>}
    </div>
  );
}

export function CallPage({ id }: { id: string }) {
  const { data, error } = useRead('record', { object: 'task', id });
  if (!data) return <Problem text={error} />;
  return <Call key={data.record.id} data={data} />;
}

function Call({ data }: { data: Json }) {
  const t = data.record as Json, id = t.id as string, done = t.status === 'completed';
  const { schema, save } = useApp(), person = t.links_.contact, company = t.links_.company, phone = t.links_.phone;
  const [said, setSaid] = useState<string>(t.transcript ?? ''), [findings, setFindings] = useState<string>(t.findings ?? ''), [notes, setNotes] = useState('');
  const [outcome, setOutcome] = useState<string>(t.outcome ?? ''), [next, setNext] = useState<string>(t.next_step ?? ''), [on, setOn] = useState<string>(t.next_date ?? ''), [word, setWord] = useState('');
  // the number a call is made from; a call not finished yet starts on this phone's own, the first one
  const numbers = schema.call_numbers.map((n) => `${n.name}, ${n.number}`), [from, setFrom] = useState<string>(t.called_from ?? '');
  const shown = from || (done ? '' : numbers[0] ?? ''), choices = shown && !numbers.includes(shown) ? [...numbers, shown] : numbers;
  const field = (k: string) => schema.fields.task.find((f) => f.key === k)!;
  const update = (values: Json, msg?: string) => save([{ op: 'update', object: 'task', id, values }], msg);
  const hits = matched(said, list(t.watch_words)), asked = list(t.asked), questions = textLines(t.questions);
  // a cue card is "words: what to show"; several words may be split by commas
  const cues = textLines(t.cues).map((line) => { const i = line.indexOf(':'), words = i < 0 ? [] : line.slice(0, i).split(',').map((s) => s.trim()).filter(Boolean); return { words, show: i < 0 ? line : line.slice(i + 1).trim(), hit: matched(said, words).some((m) => m.lines.length) }; });
  const values = () => ({ ...(said !== (t.transcript ?? '') && { transcript: said }), ...(findings !== (t.findings ?? '') && { findings }), ...(from !== (t.called_from ?? '') && { called_from: from || null }) });
  const finish = () => {
    const logged = { ...values(), ...(shown !== (t.called_from ?? '') && { called_from: shown }) };
    return save([...(Object.keys(logged).length ? [{ op: 'update', object: 'task', id, values: logged }] : []),
      { op: 'complete_task', id, text: notes, ...(outcome && { outcome }), ...(next && { next_step: next }), ...(on && { next_date: on }) }], 'Call logged');
  };
  const consent = (state: string, label: string) => <button aria-pressed={t.consent === state} onClick={() => void save([{ op: 'consent', id, state }], 'Consent noted')}>{label}</button>;
  return (
    <div className="day">
      <p className="crumb"><a href="#/calls">Calls</a></p>
      <h1>{t.title}</h1>
      <p className="sub">
        {[person && ['contact', person], company && ['company', company], t.links_.deal && ['deal', t.links_.deal]].filter(Boolean).map((x, i) => { const [o, r] = x as [Obj, Json]; return <span key={r.id}>{i > 0 && ' · '}<a href={hrefOf(o, r.id)}>{r.title}</a></span>; })}
        {' · '}{done ? `Done ${when(t.completed_at)}` : t.due_at ? when(t.due_at) : 'In the queue'}{t.source_agent && <> · <By who={t.source_agent} kind="bot" /></>}
      </p>
      {choices.length > 0 && <FieldRow field={{ label: 'Call from' }}>{(i) => <select id={i} value={shown} onChange={(e) => setFrom(e.target.value)}>
        {done && <option value="">Not noted</option>}{choices.map((n) => <option key={n}>{n}</option>)}</select>}</FieldRow>}
      {!done && shown !== (numbers[0] ?? '') && <p><small>Your phone still dials from its own number. Calling from this one needs our own phone line, which comes with hosting, so for now this only notes your choice.</small></p>}
      <p className="actions">
        {phone ? <a className="button main" href={tel(phone)}><Phone size={16} aria-hidden /> Call {phone}</a>
          : <span>No phone number yet.{person && <> <a href={hrefOf('contact', person.id)}>Add one</a></>}</span>}
        <a href={hrefOf('task', id)}>Edit task</a>
      </p>

      {t.reasoning && <section><h2>Why</h2><p className="long">{t.reasoning}</p></section>}
      {t.suggested_script && <section><h2>Talking points</h2><p className="long">{t.suggested_script}</p></section>}

      <section aria-label="Recording"><h2>Recording</h2>
        {(t.consent === 'refused' || t.consent === 'withdrawn') && <p className="notice" role="alert">Do not record. If recording is on, stop it now.</p>}
        {t.consent === 'agreed' && <p>They agreed to be recorded.</p>}
        <div className="actions">{consent('asked', 'I asked')}{consent('agreed', 'They agreed')}{consent('refused', 'They said no')}{(t.consent === 'agreed' || t.consent === 'withdrawn') && consent('withdrawn', 'They took it back')}</div>
        <p><small>On an iPhone, start recording during the call with More, then Call Recording, and end it with Stop. Everyone on the call hears that it is being recorded.</small></p>
        {t.consent_log?.length > 0 && <p><small>{t.consent_log.map((c: Json) => `${c.state} ${when(c.at)}`).join(' · ')}</small></p>}
      </section>

      {cues.length > 0 && <section aria-label="Cue cards"><h2>Cue cards</h2>
        <ul className="cards">{cues.map((c, i) => <li key={i} className={c.hit ? 'hit' : undefined}><div><small>{c.words.join(', ')}{c.hit && ' · came up'}</small>{c.show}</div></li>)}</ul>
      </section>}

      {questions.length > 0 && <section aria-label="Questions to ask"><h2>Questions to ask</h2>
        {questions.map((q) => <label key={q} className="check"><input type="checkbox" checked={asked.includes(q)} onChange={(e) => void update({ asked: e.target.checked ? [...asked, q] : asked.filter((x) => x !== q) }, 'Saved')} /> {q}</label>)}
      </section>}

      <section aria-label="Listen for"><h2>Listen for</h2>
        {t.watch_notes && <p className="long">{t.watch_notes}</p>}
        <ul className="plain">{hits.map((m) => <li key={m.word}><b>{m.word}</b>{said.trim() && (m.lines.length ? <>: {m.lines.map((l, i) => <q key={i}>{l}</q>)}</> : <small> not found</small>)}</li>)}</ul>
        <form className="tools" onSubmit={async (e) => { e.preventDefault(); if (word.trim() && (await update({ watch_words: [...list(t.watch_words), word.trim()] }, 'Added'))) setWord(''); }}>
          <input aria-label="Another word or phrase" placeholder="Another word or phrase" value={word} onChange={(e) => setWord(e.target.value)} /><button>Add</button></form>
      </section>

      {person && <section aria-label="Last time"><h2>Before this</h2><Timeline object="contact" id={person.id} /></section>}

      <section aria-label="After the call"><h2>{done ? 'What happened' : 'After the call'}</h2>
        <form onSubmit={async (e) => { e.preventDefault(); if (done) await update({ ...values(), outcome: outcome || null, next_step: next || null, next_date: on || null }); else if (await finish()) go('#/calls'); }}>
          {!done && <><FieldRow field={{ label: 'How did it go?' }}>{(i) => <Input id={i} field={field('outcome')} value={outcome} onChange={(x) => setOutcome(x ?? '')} />}</FieldRow>
            <FieldRow field={{ label: 'Notes' }}>{(i) => <textarea id={i} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />}</FieldRow></>}
          <FieldRow field={{ label: 'Transcript (paste it from the Notes app)' }}>{(i) => <textarea id={i} rows={5} value={said} onChange={(e) => setSaid(e.target.value)} />}</FieldRow>
          <FieldRow field={{ label: 'What the call covered' }}>{(i) => <textarea id={i} rows={3} value={findings} onChange={(e) => setFindings(e.target.value)} />}</FieldRow>
          <FieldRow field={{ label: 'Next step' }}>{(i) => <input id={i} value={next} onChange={(e) => setNext(e.target.value)} />}</FieldRow>
          <FieldRow field={{ label: 'Next date' }}>{(i) => <input id={i} type="date" value={on} onChange={(e) => setOn(e.target.value)} />}</FieldRow>
          <footer className="actions"><button className="main">{done ? 'Save changes' : 'Finish call'}</button>
            {!done && <button type="button" disabled={!Object.keys(values()).length} onClick={() => void update(values())}>Save for later</button>}</footer>
        </form>
      </section>

      <section aria-label="Who hears about it"><h2>Who hears about it</h2>
        <ul className="plain">{data.told.map((w: Json) => <li key={w.bot}><By who={w.bot} kind="bot" /> <small>{{ assigned: 'asked for this call', named: 'named on the task', following: 'follows them' }[w.why as string]}{w.collected_at ? `, read it ${when(w.collected_at)}` : w.sent_at ? ', waiting for it to be read' : ''}</small></li>)}</ul>
        {!data.told.length && <Empty>No bot. Follow the person or company with one to tell it.</Empty>}
      </section>
    </div>
  );
}
