import { useState } from 'react';
import type { Json, Obj } from '../api';
import { FieldRow, Input, Panel, RecordPicker, useApp } from '../ui';

export type LogKind = 'note' | 'call' | 'message' | 'email' | 'meeting';
const KINDS: [LogKind, string, string][] = [['call', 'Call', 'Log call'], ['message', 'Text or social media message', 'Log message'], ['email', 'Email', 'Log email'], ['meeting', 'Meeting', 'Log meeting'], ['note', 'Note', 'Add note']];
const NETWORKS = ['WhatsApp', 'Instagram', 'Facebook Messenger', 'LinkedIn', 'Telegram', 'Signal', 'X'];

/** Writes something down on the timeline. Without `on` it asks who it was with, and without `kind` what it was. */
export function Log({ kind: given, on, links = [], onClose }: { kind?: LogKind; on?: { object: Obj; id: string }; links?: Json[]; onClose: () => void }) {
  const { save, schema } = useApp(), [text, setText] = useState(''), [title, setTitle] = useState(''), [outcome, setOutcome] = useState(''), [at, setAt] = useState<string | null>(null), [also, setAlso] = useState<string[]>([]);
  const [kind, setKind] = useState<LogKind>(given ?? 'call'), [who, setWho] = useState<{ id: string; title: string } | null>(null), [missing, setMissing] = useState(false);
  const [where, setWhere] = useState('text'), [name, setName] = useState(''), [direction, setDirection] = useState('in');
  const f = schema.fields.task.find((x) => x.key === 'outcome')!, about = on ?? (who && { object: 'contact' as Obj, id: who.id });
  return (
    <Panel title={given ? KINDS.find(([k]) => k === given)![2] : 'Log something'} onClose={onClose}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        if (!about) { setMissing(true); return; }
        const to = [about, ...links.filter((l) => also.includes(l.id)).map((l) => ({ object: l.object, id: l.id }))];
        const what = kind !== 'message' ? { kind } : where === 'text' ? { kind: 'text', direction } : { kind: 'social', network: where === 'other' ? name : where, direction };
        const titled = kind === 'email' || kind === 'meeting';
        if (await save([{ op: 'log', ...what, text, on: to, ...(titled && title && { title }), ...(kind === 'call' && outcome && { outcome }), ...(at && { at }) }], 'Added to the timeline')) onClose();
      }}>
        {!given && <FieldRow field={{ label: 'What was it?' }}>{(i) => <select id={i} value={kind} onChange={(e) => setKind(e.target.value as LogKind)}>{KINDS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select>}</FieldRow>}
        {!on && <FieldRow field={{ label: 'Who was it with?' }}>{(i) => <RecordPicker id={i} object="contact" value={who?.id} title={who?.title} onPick={(x) => { setWho(x); setMissing(false); }} />}</FieldRow>}
        {missing && <p role="alert">Pick the person first.</p>}
        {kind === 'message' && <>
          <FieldRow field={{ label: 'Where' }}>{(i) => <select id={i} value={where} onChange={(e) => setWhere(e.target.value)}><option value="text">Text message</option>{NETWORKS.map((n) => <option key={n}>{n}</option>)}<option value="other">Somewhere else</option></select>}</FieldRow>
          {where === 'other' && <FieldRow field={{ label: 'Name of the network' }}>{(i) => <input id={i} required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />}</FieldRow>}
          <FieldRow field={{ label: 'Who wrote it?' }}>{(i) => <select id={i} value={direction} onChange={(e) => setDirection(e.target.value)}><option value="in">They did</option><option value="out">I did</option></select>}</FieldRow>
        </>}
        {(kind === 'email' || kind === 'meeting') && <FieldRow field={{ label: kind === 'email' ? 'Subject' : 'Title' }}>{(i) => <input id={i} value={title} onChange={(e) => setTitle(e.target.value)} />}</FieldRow>}
        <FieldRow field={{ label: kind === 'note' ? 'Note' : kind === 'message' ? 'What it said' : 'What happened' }}>{(i) => <textarea id={i} rows={6} autoFocus={!!given} value={text} onChange={(e) => setText(e.target.value)} />}</FieldRow>
        {kind === 'call' && <FieldRow field={f}>{(i) => <Input id={i} field={f} value={outcome} onChange={(x) => setOutcome(x ?? '')} />}</FieldRow>}
        {kind !== 'note' && <FieldRow field={{ label: 'When (now, if left empty)' }}>{(i) => <Input id={i} field={{ ...f, type: 'datetime' }} value={at} onChange={setAt} />}</FieldRow>}
        {links.length > 0 && <fieldset><legend>Also show it on</legend>{links.map((l) => <label key={l.id} className="check"><input type="checkbox" checked={also.includes(l.id)} onChange={(e) => setAlso(e.target.checked ? [...also, l.id] : also.filter((x) => x !== l.id))} /> {l.title}</label>)}</fieldset>}
        <footer><button className="main">Save</button><button type="button" onClick={onClose}>Cancel</button></footer>
      </form>
    </Panel>
  );
}
