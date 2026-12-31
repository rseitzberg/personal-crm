// Contacts to and from files: CSV for spreadsheets, vCard (.vcf) for phones and address books.
// Plain text in and out, so it works in browsers with strict security settings.

/** One value of one record on its way into a file. `key` is the CRM field, `label` what the screen calls it. */
export type Cell = { key: string; label: string; value: string };
export type Card = { company: boolean; first: string; last: string; name: string; cells: Cell[] };

/** Between several values in one cell, the way Google writes them and the import reads them. */
export const SEVERAL = ' ::: ';
const list = (v: string) => v.split(SEVERAL).map((x) => x.trim()).filter(Boolean);

// A spreadsheet runs a cell that starts like a formula. Phone numbers and plain numbers are left as they are.
const safe = (v: string) => (/^[=@\t\r]/.test(v) || (/^[+-]/.test(v) && !/^[+-][\d\s().-]*$/.test(v)) ? `'${v}` : v);
const quote = (v: string) => (/[",;\t\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** Starts with a byte order mark, without which Excel garbles accented letters. */
export const toCsv = (columns: string[], rows: string[][]) => `\uFEFF${[columns, ...rows].map((r) => r.map((v) => quote(safe(v))).join(',')).join('\r\n')}\r\n`;

const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
/** Long lines are folded at 75 bytes, never through the middle of a letter. */
const fold = (line: string) => {
  const size = new TextEncoder();
  let out = '', n = 0;
  for (const c of line) {
    const b = size.encode(c).length;
    if (n + b > 75) { out += '\r\n '; n = 1; }
    out += c; n += b;
  }
  return out;
};

/** vCard 3.0, the version phones and address books read most widely. */
export function toVcf(cards: Card[]): string {
  return cards.map((c) => {
    const at = (key: string) => c.cells.find((x) => x.key === key)?.value ?? '';
    const reach = [...list(at('email')), ...list(at('more_emails')), ...list(at('phone')), ...list(at('more_phones'))];
    const title = c.name || [c.first, c.last].filter(Boolean).join(' ') || reach[0] || 'No name';
    const lines = ['BEGIN:VCARD', 'VERSION:3.0', `N:${c.company ? ';' : `${esc(c.last)};${esc(c.first)}`};;;`, `FN:${esc(title)}`];
    if (c.company) lines.push(`ORG:${esc(title)}`, 'X-ABSHOWAS:COMPANY');
    const notes: string[] = [];
    for (const { key, label, value } of c.cells) {
      if (!value) continue;
      if (key === 'email' || key === 'more_emails') lines.push(...list(value).map((v) => `EMAIL;TYPE=INTERNET:${esc(v)}`));
      else if (key === 'phone' || key === 'more_phones') lines.push(...list(value).map((v) => `TEL:${esc(v)}`));
      else if (key === 'company' && !c.company) lines.push(`ORG:${esc(value)}`);
      else if (key === 'job_title') lines.push(`TITLE:${esc(value)}`);
      else if (key === 'address') lines.push(`ADR:;;${esc(value)};;;;`);
      else if (key === 'birthday') lines.push(`BDAY:${value.slice(0, 10)}`);
      else if (key === 'website' || (key === 'domain' && !at('website'))) lines.push(`URL:${esc(value)}`);
      else if (key !== 'domain') notes.push(`${label}: ${value}`);
    }
    if (notes.length) lines.push(`NOTE:${esc(notes.join('\n'))}`);
    return [...lines, 'END:VCARD'].map(fold).join('\r\n');
  }).join('\r\n') + (cards.length ? '\r\n' : '');
}

type Line = { name: string; params: string; value: string };
const quoted = (l: string) => /^[^:]*QUOTED-PRINTABLE/i.test(l);

/** Puts folded lines back together and splits the file into cards. */
function cardsIn(text: string): Line[][] {
  const lines: string[] = [];
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const prev = lines[lines.length - 1];
    if (prev !== undefined && quoted(prev) && prev.endsWith('=')) lines[lines.length - 1] = prev.slice(0, -1) + raw.replace(/^[ \t]/, '');
    else if (prev !== undefined && /^[ \t]/.test(raw)) lines[lines.length - 1] = prev + raw.slice(1);
    else lines.push(raw);
  }
  const cards: Line[][] = [];
  let card: Line[] | null = null;
  for (const l of lines) {
    if (/^\s*BEGIN:VCARD\s*$/i.test(l)) card = [];
    else if (/^\s*END:VCARD\s*$/i.test(l)) { if (card) cards.push(card); card = null; }
    else if (card) {
      // group.NAME;PARAM="may hold : or ;":value
      const m = l.match(/^(?:[\w-]+\.)?([\w-]+)((?:;(?:"[^"]*"|[^":;])*)*):([\s\S]*)$/);
      if (m) card.push({ name: m[1].toUpperCase(), params: m[2].toUpperCase(), value: quoted(l) ? decode(m[3], m[2].match(/CHARSET=([\w-]+)/i)?.[1]) : m[3] });
    }
  }
  return cards;
}

/** The old "quoted printable" way of writing letters outside plain English. */
function decode(v: string, charset = 'utf-8') {
  const bytes: number[] = [];
  for (let i = 0; i < v.length; i++) {
    const hex = v[i] === '=' ? v.slice(i + 1, i + 3) : '';
    if (/^[0-9a-f]{2}$/i.test(hex)) { bytes.push(parseInt(hex, 16)); i += 2; } else bytes.push(v.charCodeAt(i));
  }
  try { return new TextDecoder(charset).decode(new Uint8Array(bytes)); } catch { return v; }
}

/** Splits at a separator that has no backslash before it, then removes the backslashes. */
function parts(v: string, sep = ';'): string[] {
  const out = [''];
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '\\' && i + 1 < v.length) { const c = v[++i]; out[out.length - 1] += c === 'n' || c === 'N' ? '\n' : c; }
    else if (v[i] === sep) out.push('');
    else out[out.length - 1] += v[i];
  }
  return out.map((x) => x.trim());
}
const plain = (v: string) => parts(v, '\0')[0];

const HEADINGS = ['First name', 'Last name', 'Full name', 'Company', 'Job title', 'Email', 'Other emails', 'Phone', 'Other phones', 'Address', 'Birthday', 'Website', 'Company phone', 'Company address', 'About', 'Notes'];

/** Contact cards as a table, so they go through the same matching and check as a CSV file. */
export function parseVcf(text: string): { columns: string[]; rows: string[][] } {
  const made = cardsIn(text).map((card) => {
    const all = (name: string) => card.filter((l) => l.name === name && l.value.trim());
    // the number or address marked as preferred goes first
    const best = (name: string) => [...all(name)].sort((a, b) => Number(/PREF/.test(b.params)) - Number(/PREF/.test(a.params)));
    const emails = best('EMAIL').map((l) => plain(l.value)), phones = best('TEL').map((l) => plain(l.value).replace(/^tel:/i, ''));
    const addresses = best('ADR').map((l) => parts(l.value).filter(Boolean).join(', ').replace(/\n/g, ', ')).filter(Boolean), sites = best('URL').map((l) => plain(l.value));
    const [last = '', first = '', middle = ''] = all('N')[0] ? parts(all('N')[0].value) : [], fn = plain(all('FN')[0]?.value ?? ''), org = parts(all('ORG')[0]?.value ?? '').filter(Boolean);
    const firm = /COMPANY/i.test(all('X-ABSHOWAS')[0]?.value ?? '') || (!first && !last && !!org.length && (!fn || fn === org[0]));
    const notes = all('NOTE').map((l) => plain(l.value)), row: Record<string, string> = {};
    if (firm) {
      row.Company = org[0] || fn;
      row['Company phone'] = phones[0] ?? ''; row['Company address'] = addresses[0] ?? ''; row.Website = sites[0] ?? '';
      // companies have no email field, and the rest has nowhere else to go
      row.About = [...notes, ...emails.map((v) => `Email: ${v}`), ...phones.slice(1).map((v) => `Phone: ${v}`), ...addresses.slice(1).map((v) => `Address: ${v}`)].join('\n');
    } else {
      row['First name'] = [first, middle].filter(Boolean).join(' '); row['Last name'] = last;
      if (!first && !last && ![...emails, ...phones].includes(fn)) row['Full name'] = fn;
      row.Company = org[0] ?? ''; row['Job title'] = plain(all('TITLE')[0]?.value ?? '');
      row.Email = emails[0] ?? ''; row['Other emails'] = emails.slice(1).join(SEVERAL);
      row.Phone = phones[0] ?? ''; row['Other phones'] = phones.slice(1).join(SEVERAL);
      row.Address = addresses[0] ?? '';
      for (const a of addresses.slice(1)) notes.push(`Address: ${a}`);
      // a birthday needs its year; without one it is kept as a note
      const b = all('BDAY')[0], day = b?.value.trim().match(/^(\d{4}|--)-?(\d\d)-?(\d\d)/);
      if (day && day[1] !== '--' && !/OMIT-YEAR/.test(b!.params)) row.Birthday = `${day[1]}-${day[2]}-${day[3]}`;
      else if (day) notes.push(`Birthday: ${day[2]}-${day[3]} (no year)`);
      // without a company, a website in its own column would make a company out of a person's page
      if (org.length) row.Website = sites[0] ?? '';
      for (const s of org.length ? sites.slice(1) : sites) notes.push(`Website: ${s}`);
      row.Notes = notes.join('\n');
    }
    return row;
  }).filter((row) => Object.values(row).some(Boolean));
  const columns = HEADINGS.filter((h) => made.some((row) => row[h]));
  return { columns, rows: made.map((row) => columns.map((h) => row[h] ?? '')) };
}

/** Hands the person a file to keep. */
export function download(name: string, type: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` })), a = document.createElement('a');
  a.href = url; a.download = name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'contacts';
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
