import { useState } from 'react';
import { parseCsv } from '../../../supabase/functions/crm/csv';
import { type Json, type Obj, type Op, explain, tryOut, undo } from '../api';
import { parseVcf } from '../files';
import { type Schema, useRead, when } from '../lib';
import { By, Empty, FieldRow, Problem, useApp } from '../ui';

type File_ = { name: string; columns: string[]; rows: string[][]; cards: boolean };
export function Totals({ s, waiting }: { s: Json; waiting?: boolean }) {
  const parts = [[s.contacts_created, 'new contacts'], [s.companies_created, 'new companies'], [s.records_updated, 'updated'], [s.associations_created, 'linked'], [s.rows_already_here, 'already here, left alone'], [s.rows_failed, 'rows left out']].filter(([n]) => n > 0);
  return (
    <>
      <p className="totals">{parts.map(([n, t]) => <span key={t}><b>{n}</b> {t}</span>)}{!parts.length && <span>{waiting ? 'Nothing would change.' : 'Nothing changed. Everyone in the file was already here.'}</span>}</p>
      {s.error_count > 0 && <details><summary>{s.error_count} {s.error_count === 1 ? 'problem' : 'problems'}</summary><ul className="plain">{(s.errors as Json[]).map((e, i) => <li key={i}>Row {e.row}{e.column && `, ${e.column}`}: {e.value && <>“{e.value}” </>}{e.problem}</li>)}</ul>{s.error_count > s.errors.length && <p>Only the first {s.errors.length} are shown.</p>}</details>}
    </>
  );
}

export function Import() {
  const [file, setFile] = useState<File_ | null>(null), [done, setDone] = useState<Json | null>(null), [bad, setBad] = useState(''), [over, setOver] = useState(false);
  const open = async (f?: File) => {
    if (!f) return;
    setBad(''); setDone(null);
    if (/\.(xlsx?|numbers|ods)$/i.test(f.name)) return setBad('That is a spreadsheet file. In your spreadsheet, choose Download or Save as, then CSV, and pick that file here.');
    const bytes = await f.arrayBuffer(); let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
    const cards = /\.vcf$/i.test(f.name) || /^\uFEFF?\s*BEGIN:VCARD/i.test(text), t = cards ? parseVcf(text) : parseCsv(text);
    if (!t.rows.length) return setBad(cards ? 'No contact cards found in that file.' : 'No rows found in that file. It needs a line of headings and at least one row.');
    if (t.rows.length > 2000) return setBad(`That file has ${t.rows.length.toLocaleString()} ${cards ? 'cards' : 'rows'}. The most at a time is 2,000, so please split it.`);
    setFile({ name: f.name.replace(/\.[^.]+$/, ''), cards, ...t });
  };
  if (file) return <Match key={file.name} file={file} cancel={() => setFile(null)} done={(s) => { setFile(null); setDone(s); }} />;
  return (
    <>
      <h1>Import</h1>
      {done && <section className="change" role="status"><h2>{done.name} is in</h2><Totals s={done} /><p>{done.segment_id && <><a href={`#/${done.contacts_created || !done.companies_created ? 'contacts' : 'companies'}?segment=${done.segment_id}`}>Open the segment</a> · </>}<a href="#/contacts">See your contacts</a></p></section>}
      <Problem text={bad} />
      <div className={over ? 'drop over' : 'drop'} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); void open(e.dataTransfer.files[0]); }}>
        <label htmlFor="csv"><b>Choose a CSV or contact card file</b> of contacts, companies, or both</label>
        <p><input id="csv" type="file" accept=".csv,.tsv,.txt,.vcf,text/csv,text/vcard,text/x-vcard" onChange={(e) => void open(e.target.files?.[0])} /></p>
        <small>CSV exports from Google Contacts, HubSpot, Excel and Google Sheets work, and so do .vcf cards from a phone or address book. Photos on cards are left out. Nothing is saved until you have seen what will happen.</small>
      </div>
      <History />
    </>
  );
}

function History() {
  const { data, error } = useRead<Json[]>('imports'), { attempt } = useApp();
  return (
    <section><h2>Earlier imports</h2><Problem text={error} />
      {data?.map((i) => <div key={i.id} className="change"><p><b>{i.name}</b> <small>{when(i.created_at)} · <By who={i.by} kind={i.by_kind} /></small>{i.status === 'undone' && <span className="tag">undone</span>}</p><Totals s={i.summary} />
        {i.status === 'applied' && <button onClick={() => void attempt(undo(i.change_id), 'Import undone. Anything edited since was left as it is.')}>Undo this import</button>}</div>)}
      {data && !data.length && <Empty>None yet.</Empty>}</section>
  );
}

const EXTRA = [['contact.full_name', 'Full name'], ['contact.note', 'Note on the timeline']];
const targets = (schema: Schema, o: Obj) => schema.fields[o].filter((f) => !f.read_only && !['user', 'record'].includes(f.type)).map((f) => [`${o}.${f.key}`, f.label]);

function Match({ file, cancel, done }: { file: File_; cancel: () => void; done: (s: Json) => void }) {
  const { schema, save, say } = useApp(), { data: guess, error } = useRead<(string | null)[]>('import_map', { columns: file.columns });
  const [own, setOwn] = useState<(string | null)[] | null>(null), map = own ?? guess, [keep, setKeep] = useState<string[]>([]), [update, setUpdate] = useState(true), [name, setName] = useState(file.name), [asSegment, setAs] = useState(false), [segment, setSegment] = useState(file.name);
  const [seen, setSeen] = useState<{ of: string; s: Json } | null>(null), [busy, setBusy] = useState(false), [bad, setBad] = useState('');
  if (!map) return <Problem text={error} />;
  const op: Op = { op: 'import', name, columns: file.columns, rows: file.rows, map, keep: keep.filter((k) => map.includes(k)), update_existing: update, ...(asSegment && { segment }) };
  const settings = JSON.stringify({ ...op, rows: 0 }), current = seen?.of === settings ? seen.s : null;
  const set = (i: number, t: string | null) => setOwn(map.map((x, j) => (j === i ? t : x === t && t && !/note$|more_/.test(t) ? null : x)));
  const make = async (i: number, o: Obj) => {
    const r = await save([{ op: 'create_field', object: o, label: file.columns[i], type: 'text' }], 'Field added');
    if (r) set(i, `${o}.${r.results[0].field}`);
  };
  const go = async (real: boolean) => {
    setBusy(true); setBad('');
    try {
      if (real) { const r = await save([op], 'Imported'); if (r) done(r.results[0]); } else setSeen({ of: settings, s: (await tryOut([op])).results[0] });
    } catch (e) { setBad(explain(e)); }
    setBusy(false);
  };
  return (
    <>
      <p className="crumb"><button className="link" onClick={cancel}>Choose another file</button></p>
      <h1>Match the columns</h1>
      <p>{file.rows.length.toLocaleString()} {file.cards ? 'card' : 'row'}{file.rows.length === 1 ? '' : 's'} in {file.name}. Check where each column goes. People are matched by email, then phone; companies by domain, then phone, then name.</p>
      <table className="map"><thead><tr><th>Column</th><th>Goes to</th><th>If there is a value already</th></tr></thead><tbody>{file.columns.map((c, i) => (
        <tr key={i}><th scope="row">{c || `Column ${i + 1}`}<small>{file.rows.map((r) => r[i]).filter(Boolean).slice(0, 2).join(', ').slice(0, 80)}</small></th>
          <td><select aria-label={`${c} goes to`} value={map[i] ?? ''} onChange={(e) => (e.target.value.startsWith('new:') ? void make(i, e.target.value.slice(4) as Obj) : set(i, e.target.value || null))}>
            <option value="">Leave out</option><optgroup label="Contact">{[...EXTRA, ...targets(schema, 'contact')].map(([k, l]) => <option key={k} value={k}>{l}</option>)}</optgroup>
            <optgroup label="Company">{targets(schema, 'company').map(([k, l]) => <option key={k} value={k}>Company {l.toLowerCase()}</option>)}</optgroup>
            {c && <optgroup label="New field"><option value="new:contact">Add “{c}” to contacts</option><option value="new:company">Add “{c}” to companies</option></optgroup>}</select></td>
          <td>{map[i] && map[i] !== 'contact.note' && !map[i]!.includes('more_') && <label className="check"><input type="checkbox" disabled={!update} checked={keep.includes(map[i]!)} onChange={(e) => setKeep(e.target.checked ? [...keep, map[i]!] : keep.filter((k) => k !== map[i]))} /> Keep the old value</label>}</td></tr>))}</tbody></table>
      <section>
        <FieldRow field={{ label: 'Name of this import' }}>{(i) => <input id={i} value={name} onChange={(e) => setName(e.target.value)} />}</FieldRow>
        <label className="check"><input type="checkbox" checked={update} onChange={(e) => setUpdate(e.target.checked)} /> Update people and companies that are already here</label>
        <label className="check"><input type="checkbox" checked={asSegment} onChange={(e) => setAs(e.target.checked)} /> Also save them as a segment</label>
        {asSegment && <FieldRow field={{ label: 'Name of the segment' }}>{(i) => <input id={i} required value={segment} onChange={(e) => setSegment(e.target.value)} />}</FieldRow>}
        <Problem text={bad} />
        {current && <div className="change" role="status"><h2>What will happen</h2><Totals s={current} waiting /></div>}
        <div className="actions">{current ? <button className="main" disabled={busy} onClick={() => void go(true)}>{busy ? 'Importing…' : 'Import'}</button> : <button className="main" disabled={busy || !map.some(Boolean)} onClick={() => void go(false)}>{busy ? 'Checking…' : 'Check first'}</button>}
          <button disabled={busy} onClick={() => { cancel(); say('Nothing was imported'); }}>Cancel</button></div>
      </section>
    </>
  );
}
