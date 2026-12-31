import { useState } from 'react';
import { type Json, type Obj, explain, read } from '../api';
import { type Card, SEVERAL, download, toCsv, toVcf } from '../files';
import { type Field, type Schema, low, show } from '../lib';
import { Panel, Problem, useApp } from '../ui';

/** As a file wants it: dates and numbers stay sortable, choices and links by their names. */
function text(f: Field, row: Json, schema: Schema): string {
  if (f.type === 'extra') { const x = row.links_[f.key]; return x && typeof x === 'object' ? x.title : String(x ?? ''); }
  const v = row[f.key];
  if (v == null || v === '') return '';
  if (f.type === 'list') return (v as string[]).join(SEVERAL);
  return ['date', 'datetime', 'currency', 'number'].includes(f.type) ? String(v) : show(f, v, schema, row);
}

/** Every record that matches, not only the page on screen. */
async function everything(args: Json): Promise<Json[]> {
  const rows: Json[] = [];
  for (;;) {
    const r = await read('list', { ...args, limit: 200, offset: rows.length });
    rows.push(...r.rows);
    if (!r.rows.length || rows.length >= r.total) return rows;
  }
}

export function SaveFile({ object, name, columns, query, picked, total, onClose }: { object: Obj; name: string; columns: Field[]; query: Json; picked: string[]; total: number; onClose: () => void }) {
  const { schema, say } = useApp(), [busy, setBusy] = useState(false), [bad, setBad] = useState('');
  const n = picked.length || total;
  const save = async (kind: 'csv' | 'vcf') => {
    setBusy(true); setBad('');
    try {
      // ticked records are saved even if the search or filter has since moved on from them
      const rows = picked.length ? (await everything({ object, sort: query.sort })).filter((r) => picked.includes(r.id)) : await everything({ object, ...query });
      const names = schema.fields[object].filter((f) => (object === 'contact' ? ['first_name', 'last_name'] : ['name']).includes(f.key));
      const shown = columns.filter((f) => !names.some((x) => x.key === f.key));
      if (kind === 'csv') download(`${name}.csv`, 'text/csv', toCsv([...names, ...shown].map((f) => f.label), rows.map((r) => [...names, ...shown].map((f) => text(f, r, schema)))));
      else download(`${name}.vcf`, 'text/vcard', toVcf(rows.map((r): Card => ({
        company: object === 'company', first: r.first_name ?? '', last: r.last_name ?? '', name: r.title_ ?? '',
        cells: shown.map((f) => ({ key: f.key, label: f.label, value: text(f, r, schema) })),
      }))));
      say(`Saved ${rows.length} to a file`); onClose();
    } catch (e) { setBad(explain(e)); setBusy(false); }
  };
  return (
    <Panel title="Save to a file" onClose={onClose}>
      <p>{picked.length ? `The ${n} you ticked` : `All ${n} ${low(object, n !== 1)} in this list`}, with the name and the columns shown. Use Columns first to add or remove some.</p>
      <p><small>CSV opens in a spreadsheet.{object !== 'deal' && ' Contact cards open in a phone or address book.'}</small></p>
      <Problem text={bad} />
      <div className="actions">
        <button className="main" disabled={busy || !n} onClick={() => void save('csv')}>CSV file</button>
        {object !== 'deal' && <button disabled={busy || !n} onClick={() => void save('vcf')}>Contact cards (.vcf)</button>}
      </div>
    </Panel>
  );
}
