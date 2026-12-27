import { useState } from 'react';
import { type Json, type Obj, manage, undo } from '../api';
import { hrefOf, low, useRead, when } from '../lib';
import { By, FieldRow, Panel, useApp } from '../ui';

const DID: Record<string, string> = { added: 'Added', changed: 'Changed', merged: 'Merged', archived: 'Archived', note: 'Note on', call: 'Call with', email: 'Email with', meeting: 'Meeting with', text: 'Text message with', social: 'Social media message with' };

/** Everything bots saved that the owner has not looked at, and any bot that was stopped. */
export function News() {
  const { data } = useRead('news', { limit: 20 }), { attempt } = useApp(), [all, setAll] = useState(false), [back, setBack] = useState<Json | null>(null);
  if (!data?.total && !data?.stopped.length && !data?.workflows.length) return null;
  const items = data.items as Json[], shown = all ? items : items.slice(0, 3);
  return (
    <section className="news">
      {data.stopped.map((b: Json) => (
        <div key={b.id} className="notice" role="alert"><p><b>{b.name} was stopped.</b> {b.why} It can still look things up, but it can't save anything until you let it.</p>
          <div className="actions">{b.change && <a className="button" href={`#/review/${b.change}`}>See the last one</a>}<button onClick={() => void attempt(manage('resume_bot', { id: b.id }), `${b.name} can go on`)}>Let it go on</button><button onClick={() => void attempt(manage('revoke_bot', { id: b.id }), `${b.name} can no longer get in`)}>Turn it off for good</button></div></div>))}
      {data.workflows.map((w: Json) => <div key={w.id} className="notice" role="alert"><p><b>The workflow {w.name} was paused.</b> {w.why}</p><div className="actions"><a className="button" href={`#/workflows/${w.id}`}>Open it</a></div></div>)}
      {data.total > 0 && <>
        <header className="page"><h2>Saved by your bots <small>{data.total} new</small></h2><button onClick={() => void attempt(manage('seen', { up_to: items[0].seq }), 'All marked as seen')}>All good</button></header>
        <ul className="plain">{shown.map((c) => <li key={c.id} className="change">
          {c.import ? <p><b>Import: {c.import.name}</b>, {c.import.records_created} added, {c.import.records_updated} updated</p>
            : c.told.length ? c.told.map((t: Json, i: number) => <p key={i}><b>{DID[t.did] ?? t.did}</b> {t.object && <>{['added', 'changed', 'archived', 'merged'].includes(t.did) && `${low(t.object as Obj)} `}<a href={hrefOf(t.object, t.id)}>{t.title}</a></>}{t.text && <>: {t.text}</>}</p>)
            : <p><b>Changed the setup</b>{c.titles.length > 0 && `: ${c.titles.join(', ')}`}</p>}
          {!c.import && c.count > c.told.length && <p>and {c.count - c.told.length} more</p>}
          <small>{c.answers && 'Answers what you sent back · '}{when(c.created_at)} · <By who={c.by} kind="bot" />{c.reason && ` · ${c.reason}`}</small>
          <div className="actions"><a className="button" href={`#/review/${c.id}`}>Details</a><button onClick={() => void attempt(undo(c.id), 'Undone')}>Undo</button><button onClick={() => setBack(c)}>Send back</button><button onClick={() => void attempt(manage('seen', { id: c.id }), 'Marked as seen')}>Good</button></div></li>)}</ul>
        {data.total > shown.length && (all ? <a href="#/review">See the rest in Review</a> : <button className="link" onClick={() => setAll(true)}>Show {Math.min(data.total, 20) - shown.length} more</button>)}</>}
      {back && <SendBack change={back} onClose={() => setBack(null)} />}
    </section>
  );
}

/** Tells the bot what should be different. It reads this the next time it uses the CRM. */
export function SendBack({ change: c, onClose }: { change: Json; onClose: () => void }) {
  const { attempt } = useApp(), [text, setText] = useState(''), [too, setToo] = useState(false);
  return (
    <Panel title={`Send back to ${c.by}`} onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        if (too && !(await attempt(undo(c.id), 'Undone'))) return;
        if (await attempt(manage('send_back', { id: c.id, text }), `Sent. ${c.by} reads it the next time it uses the CRM`)) onClose();
      }}>
        <FieldRow field={{ label: 'What should be different?' }}>{(i) => <textarea id={i} autoFocus required rows={4} value={text} onChange={(e) => setText(e.target.value)} />}</FieldRow>
        {c.status === 'applied' && <label className="check"><input type="checkbox" checked={too} onChange={(e) => setToo(e.target.checked)} /> Undo it as well, until the bot has fixed it</label>}
        <footer><button className="main">Send back</button><button type="button" onClick={onClose}>Cancel</button></footer>
      </form>
    </Panel>
  );
}
