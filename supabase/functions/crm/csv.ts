// Reads CSV the way spreadsheets write it: quotes, line breaks inside a cell, and commas, semicolons or tabs.
export function parseCsv(text: string): { columns: string[]; rows: string[][] } {
  const src = text.replace(/^\uFEFF/, ''), head = src.slice(0, src.search(/[\r\n]|$/)).replace(/"[^"]*"/g, '');
  const sep = [',', ';', '\t'].map((c) => [c, head.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const all: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  const endCell = () => { row.push(cell); cell = ''; }, endRow = () => { endCell(); if (row.some((c) => c.trim())) all.push(row); row = []; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) { if (c !== '"') cell += c; else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) endCell();
    else if (c === '\n' || c === '\r') { if (c === '\r' && src[i + 1] === '\n') i++; endRow(); }
    else cell += c;
  }
  if (cell || row.length) endRow();
  const [columns = [], ...rows] = all;
  return { columns: columns.map((c) => c.trim()), rows };
}

/** Rows given as objects, as lists, or as CSV text, turned into one shape. */
export function toTable(a: { csv?: string; columns?: string[]; rows?: unknown[] }): { columns: string[]; rows: unknown[][] } {
  if (typeof a.csv === 'string') return parseCsv(a.csv);
  const rows = a.rows ?? [];
  if (a.columns) return { columns: a.columns, rows: rows.map((r) => (Array.isArray(r) ? r : a.columns!.map((c) => (r as Record<string, unknown>)?.[c] ?? null))) };
  const columns = [...new Set(rows.flatMap((r) => (r && typeof r === 'object' && !Array.isArray(r) ? Object.keys(r) : [])))];
  return { columns, rows: rows.map((r) => columns.map((c) => (r as Record<string, unknown>)?.[c] ?? null)) };
}
