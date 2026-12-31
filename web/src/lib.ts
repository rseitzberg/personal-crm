import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { type Json, type Obj, explain, getVersion, onChange, read } from './api';

export type Field = { key: string; label: string; type: string; options: { value: string; label: string }[]; standard: boolean; read_only: boolean };
export type Stage = { id: string; name: string; kind: 'open' | 'won' | 'lost' };
/** `sales` off: no money, winning or losing. `item`: what one thing in it is called, if not the usual word for a deal. */
export type Pipeline = { id: string; name: string; sales: boolean; item: string | null; stages: Stage[] };
export type Schema = { fields: Record<Obj, Field[]>; segments: { id: string; name: string; object: Obj; kind: 'active' | 'static' }[]; pipelines: Pipeline[]; owners: { id: string; name: string }[]; timezone: string; currency: string; approval: Json; bulk_limit: number; check_days: number; call_numbers: { name: string; number: string }[]; names?: Names };

export const PLURAL: Record<Obj, string> = { contact: 'contacts', company: 'companies', deal: 'deals', task: 'tasks' };
/** What things are called on screen. The owner can change it in Settings; addresses and the API keep the words above. */
const PLAIN = { NAME: { contact: 'Contact', company: 'Company', deal: 'Deal', task: 'Task' }, MANY: { contact: 'Contacts', company: 'Companies', deal: 'Deals', task: 'Tasks' } };
export const NAME: Record<Obj, string> = { ...PLAIN.NAME }, MANY: Record<Obj, string> = { ...PLAIN.MANY };
export type Names = Partial<Record<Obj, { one: string; many: string }>>;
export const callThem = (n: Names = {}) => { for (const o of Object.keys(PLURAL) as Obj[]) { NAME[o] = n[o]?.one ?? PLAIN.NAME[o]; MANY[o] = n[o]?.many ?? PLAIN.MANY[o]; } };
/** In the middle of a sentence. */
export const low = (o: Obj, many = false) => (many ? MANY : NAME)[o].toLowerCase();
export const a = (o: Obj) => `${/^[aeiou]/i.test(NAME[o]) ? 'an' : 'a'} ${low(o)}`;
/** A field of a deal, worded for the pipeline it is in. Money, deal type and won or lost mean nothing outside sales. */
export const dealField = (f: Field, p?: Pipeline): Field | null => (p?.sales !== false ? f : ['amount', 'deal_type', 'status', 'lost_reason'].includes(f.key) ? null : f.key === 'close_date' ? { ...f, label: 'Target date' } : f);
export const OBJ = Object.fromEntries(Object.entries(PLURAL).map(([k, v]) => [v, k])) as Record<string, Obj>;
export const hrefOf = (o: Obj, id: string) => (o === 'task' ? `#/tasks?open=${id}` : `#/${PLURAL[o]}/${id}`);

/** Reads now, and again after every change. Keeps the last answer on screen while it does. */
export function useRead<T = any>(action: string | null, args: Json = {}): { data?: T; error?: string } {
  const v = useSyncExternalStore(onChange, getVersion), key = JSON.stringify([action, args]);
  const [got, set] = useState<{ key: string; data?: T; error?: string }>({ key: '' });
  useEffect(() => {
    if (!action) return;
    let live = true;
    read(action, args).then((data) => live && set({ key, data }), (e) => live && set((old) => ({ key, data: old.key === key ? old.data : undefined, error: explain(e) })));
    return () => { live = false; };
  }, [key, v]);
  return action ? { data: got.data, error: got.error } : {};
}

export function useRoute() {
  const hash = useSyncExternalStore((f) => { addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, () => location.hash);
  const [path, query] = hash.replace(/^#\/?/, '').split('?');
  return { parts: path.split('/').filter(Boolean), query: new URLSearchParams(query) };
}
export const go = (h: string) => { location.hash = h; };

export function useDebounced<T>(v: T, ms = 250) {
  const [d, set] = useState(v);
  useEffect(() => { const t = setTimeout(() => set(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}
export function useStored<T>(key: string, first: T) {
  const [v, set] = useState<T>(() => { try { return JSON.parse(localStorage.getItem(key) ?? '') as T; } catch { return first; } });
  return [v, useCallback((n: T) => { set(n); try { localStorage.setItem(key, JSON.stringify(n)); } catch { /* private window */ } }, [key])] as const;
}

export const money = (n: number | null | undefined, cur = 'USD') =>
  n == null ? '' : new Intl.NumberFormat(undefined, { style: 'currency', currency: cur, maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);
/** A date without a time must not slide a day when shown. */
export const day = (s?: string | null) => (s ? new Date(`${s.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
export const when = (s?: string | null) => {
  if (!s) return '';
  const d = new Date(s), now = new Date(), t = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const diff = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5);
  const word = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday'
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() && { year: 'numeric' }) });
  return `${word}, ${t}`;
};
/** A link that opens Google Calendar with the meeting filled in. Nothing is shared until the person saves it there. */
export const toCalendar = (t: Json) => {
  const at = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, ''), start = Date.parse(t.due_at);
  return `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: 'TEMPLATE', text: t.title, dates: `${at(start)}/${at(start + (t.minutes ?? 30) * 6e4)}`, ...(t.place && { location: t.place }) })}`;
};
export const toLocalInput = (s?: string | null) => { if (!s) return ''; const d = new Date(s); return new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };

export function show(f: Field, v: any, schema: Schema, row?: Json): string {
  if (v == null || v === '') return '';
  switch (f.type) {
    case 'enum': return f.options.find((o) => o.value === v)?.label ?? String(v);
    case 'currency': return money(Number(v), row?.currency ?? schema.currency);
    case 'number': return Number(v).toLocaleString();
    case 'date': return day(v);
    case 'datetime': return when(v);
    case 'boolean': return v ? 'Yes' : 'No';
    case 'list': return (v as string[]).join(', ');
    case 'user': return schema.owners.find((o) => o.id === v)?.name ?? '';
    case 'pipeline': return schema.pipelines.find((p) => p.id === v)?.name ?? '';
    case 'stage': return schema.pipelines.flatMap((p) => p.stages).find((s) => s.id === v)?.name ?? '';
    case 'record': return row?.links_?.[f.key.replace('_id', '')]?.title ?? '';
    default: return String(v);
  }
}
