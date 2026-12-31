// A small stand-in for the database, for the demo only, in plain JavaScript: some phone apps cannot run
// WebAssembly, so the real engine cannot run inside the page there. It answers the same calls with the same
// shapes. The rules that count are the ones in supabase/migrations, which have their own tests.
import type { Json, Obj, Op } from '../api';
import importSql from '../../../supabase/migrations/20261226220150_import_and_segments.sql?raw';
import tablesSql from '../../../supabase/migrations/20261226220000_tables.sql?raw';
import touchSql from '../../../supabase/migrations/20261226220700_keeping_in_touch.sql?raw';
import callsSql from '../../../supabase/migrations/20261231010000_calls.sql?raw';
import callFromSql from '../../../supabase/migrations/20261231020000_call_from.sql?raw';
import { matched } from '../words';

type Row = Json & { id: string };
type Touched = { tbl: string; id: string; before: Row | null; after: Row | null };
const TBL: Record<string, string> = { contact: 'contacts', company: 'companies', deal: 'deals', task: 'tasks' };
const ENDS = ['contact', 'company', 'deal'] as const;
const AUTHORED = ['note', 'call', 'email', 'meeting', 'text', 'social'], MET = AUTHORED.slice(1);
const fail = (m: string): never => { throw new Error(m); };
const copy = <T,>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const uuid = () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
const isId = (s: unknown) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(s));
const digits = (p?: string | null) => (p ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
const domainOf = (s?: string | null) => (s ?? '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[/?#:].*$/, '').replace(/^www\./, '') || null;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const pad = (n: number) => String(n).padStart(2, '0');
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = (plus = 0) => { const d = new Date(); d.setDate(d.getDate() + plus); return localDay(d); };

/** Which field a heading means, from the migration for the same reason. */
const HEADS = Object.fromEntries(['person', 'firm'].map((n) => [n, JSON.parse(importSql.match(new RegExp(`${n} jsonb := '({[^']*})'`))![1])])) as Record<string, Record<string, string>>;
/** The other side of a relation: a mother's other side is a child. */
const BACKS = JSON.parse(touchSql.match(/backs jsonb := '({[^']*})'/)![1]) as Record<string, string>;
/** The built-in fields, read from the migration so that there is one list. */
const builtIn = () => [...`${tablesSql}\n${touchSql}\n${callsSql}\n${callFromSql}`.matchAll(/^\s*\('(contact|company|deal|task)','(\w+)','((?:[^']|'')*)','(\w+)',(\d+),'(\[.*?\])',(true|false),(true|false)\)/gm)]
  .map(([, object, key, label, type, position, options, , ro]) => ({ id: uuid(), object, key, label: label.replaceAll("''", "'"), type, position: +position, options: JSON.parse(options), standard: true, read_only: ro === 'true', archived_at: null }));

export function createEngine(ownerId: string) {
  const db: Record<string, Map<string, Row>> = Object.fromEntries(['contacts', 'companies', 'deals', 'tasks', 'links', 'fields', 'pipelines', 'stages', 'activities', 'activity_links', 'views', 'bots', 'segments', 'segment_members', 'workflows', 'templates', 'emails', 'email_people', 'booking_pages', 'relations', 'dates', 'follows'].map((t) => [t, new Map()]));
  const settings: Json = { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago', currency: 'USD', bulk_limit: 10, check_days: 365, call_numbers: [], approval: { details: 'auto', notes: 'auto', tasks: 'auto', links: 'auto', structure: 'auto' }, names: {} };
  const changes: Json[] = [];
  let log: Touched[] | null = null, who = { kind: 'owner', name: 'You' }, seq = 0, quiet = false, importing = '', deciding = '', undoing = false;
  const all = (t: string) => [...db[t].values()], live = (t: string) => all(t).filter((r) => !r.archived_at);
  const now = () => new Date().toISOString();

  // ------------------------------------------------------------ writing rows, with a trail for undo
  const put = (tbl: string, row: Row) => {
    const before = db[tbl].get(row.id) ?? null;
    if (before && same(before, row)) return row;
    const after: Row = { ...row, ...(before && 'updated_at' in before && { updated_at: now() }) };
    if (before) confirmedByEdit(tbl, before, after);
    db[tbl].set(row.id, after); log?.push({ tbl, id: row.id, before: copy(before), after: copy(after) });
    if (!quiet) tell(tbl, before, after);
    return after;
  };
  // ------------------------------------------------------------ details that go out of date: 20261231000000_check_details.sql
  const REACH: Record<string, string[]> = { contacts: ['email', 'phone', 'more_emails', 'more_phones', 'address'], companies: ['phone', 'domain', 'website', 'address'] };
  const reachable = (tbl: string, r: Json): boolean => (tbl === 'contacts' ? !!(r.email || r.phone || r.more_emails?.length || r.more_phones?.length) : !!(r.phone || r.domain || r.website));
  // The database stamps to the microsecond. Here two saves can share a millisecond, and an undo tells confirmations
  // apart by their time, so a new one is always later than the one before it.
  const nowAfter = (last?: string | null) => new Date(Math.max(Date.now(), last ? Date.parse(last) + 1 : 0)).toISOString();
  function confirmedByEdit(tbl: string, b: Json, a: Json) {
    if (undoing || !REACH[tbl] || !same(a.confirmed_at, b.confirmed_at) || !REACH[tbl].some((k) => !same(a[k], b[k]))) return;
    if (reachable(tbl, a)) a.confirmed_at = nowAfter(b.confirmed_at); else if (reachable(tbl, b)) a.confirmed_at = null;
  }
  function toCheck(): Json[] {
    const before = new Date(Date.now() - settings.check_days * 864e5).toISOString();
    return (['contact', 'company'] as const).flatMap((o) => live(TBL[o]).filter((r) => (!r.confirmed_at && !reachable(TBL[o], r)) || (r.confirmed_at ?? r.created_at) < before)
      .map((r) => ({ object: o, id: r.id, title: title(o, r.id)!, why: !r.confirmed_at && !reachable(TBL[o], r) ? 'unreachable' : 'old', confirmed_at: r.confirmed_at ?? null, since: r.confirmed_at ?? r.created_at, email: r.email ?? null, phone: r.phone ?? null, website: r.website ?? null })))
      .sort((a, b) => +(a.why !== 'unreachable') - +(b.why !== 'unreachable') || a.since.localeCompare(b.since) || a.title.toLowerCase().localeCompare(b.title.toLowerCase()) || a.id.localeCompare(b.id));
  }
  function confirmOp(op: Op, ref: (x: any) => any): Json {
    const o = op.object as string; if (o !== 'contact' && o !== 'company') fail('bad_value: only a contact or a company can be confirmed');
    const id = liveId(o, ref(op.id)), r = db[TBL[o]].get(id)!, seen = op.at ? new Date(op.at) : new Date();
    if (Number.isNaN(+seen)) fail('bad_value: "at" is not a time'); if (+seen > Date.now() + 3e5) fail('bad_value: "at" cannot be in the future');
    if (r.archived_at) fail(`not_found: that ${o} is archived`);
    const at = op.at ? new Date(Math.min(+seen, Date.now())).toISOString() : nowAfter(r.confirmed_at);
    put(TBL[o], { ...r, confirmed_at: r.confirmed_at > at ? r.confirmed_at : at });
    return { object: o, id };
  }

  const drop = (tbl: string, id: string) => {
    const before = db[tbl].get(id); if (!before) return;
    db[tbl].delete(id); log?.push({ tbl, id, before: copy(before), after: null });
    if (tbl === 'links' && !quiet) linked('unlinked', before);
  };
  const objOf = (tbl: string) => Object.keys(TBL).find((o) => TBL[o] === tbl) as Obj | undefined;
  const title = (o: string, id?: string | null): string | null => {
    const r = id ? db[TBL[o]]?.get(id) : null; if (!r) return null;
    return o === 'contact' ? [r.first_name, r.last_name].filter(Boolean).join(' ') || r.email || r.phone : r.name ?? r.title;
  };
  const brief = (o: string, id?: string | null) => (id ? { object: o, id, title: title(o, id) } : null);
  const activity = (kind: string, name: string | null, body: string | null, data: Json, on: Json[], at?: string | null) => {
    const a = put('activities', { id: uuid(), seq: ++seq, kind, at: at ? new Date(at).toISOString() : now(), title: name, body, data: importing ? { ...data, import: importing } : data, actor: who.name, actor_kind: who.kind, retracted_at: null });
    for (const o of on) if (o.id) put('activity_links', { id: uuid(), activity_id: a.id, object: o.object, object_id: o.id });
    return a.id;
  };
  const linked = (kind: string, l: Json) => { if (importing) return; const ends = ENDS.filter((o) => l[`${o}_id`]).map((o) => brief(o, l[`${o}_id`])!); activity(kind, null, null, { ends }, ends); };
  const taskEnds = (t: Json) => [{ object: 'task', id: t.id }, ...ENDS.map((o) => ({ object: o, id: t[`${o}_id`] }))];
  const fieldsOf = (o: string) => live('fields').filter((f) => f.object === o).sort((a, b) => a.position - b.position);
  const flat = (r: Json): Json => ({ ...r.custom, ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'custom')) });

  function tell(tbl: string, b: Json | null, a: Json) {
    if (tbl === 'links' && !b) return linked('linked', a);
    const o = objOf(tbl); if (!o) return;
    const on = o === 'task' ? taskEnds(a) : [{ object: o, id: a.id }], t = title(o, a.id);
    if (!b) return void activity(o === 'task' ? 'task_created' : 'created', t, null, { object: o }, on);
    if (!!a.archived_at !== !!b.archived_at) { if (!a.merged_into && !b.merged_into) activity(a.archived_at ? 'archived' : 'restored', t, null, { object: o }, on); return; }
    if (o === 'deal' && a.stage_id !== b.stage_id) activity('stage_changed', t, null, { from: db.stages.get(b.stage_id)?.name, to: db.stages.get(a.stage_id)?.name }, on);
    if (o === 'task' && a.status === 'completed' && b.status !== 'completed') activity('task_completed', t, null, { outcome: a.outcome, next_step: a.next_step, task_type: a.task_type }, on);
    const x = flat(b), y = flat(a), ch = fieldsOf(o).filter((f) => !['stage_id', 'status', 'snoozed_until', 'transcript', 'findings', 'asked', 'skipped_at'].includes(f.key) && !same(x[f.key], y[f.key])).map((f) => ({ field: f.key, label: f.label, from: x[f.key] ?? null, to: y[f.key] ?? null }));
    if (ch.length) activity('updated', t, null, { changes: ch }, on);
  }

  // ------------------------------------------------------------ values and records
  function check(f: Json, v: any): any {
    if (v == null || (typeof v === 'string' && !v.trim())) return f.type === 'list' ? [] : null;
    if (f.type === 'list') return [...new Set((Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean))];
    const t = String(v).trim(), no = () => fail(`bad_value: "${t.slice(0, 60)}" does not fit ${f.key} (${f.type})`);
    switch (f.type) {
      case 'number': case 'currency': { const n = Number(t.replace(/[$,\s]/g, '')); return Number.isFinite(n) ? n : no(); }
      case 'date': { const d = /^\d{4}-\d\d-\d\d/.test(t) ? t.slice(0, 10) : localDay(new Date(t)); return /NaN/.test(d) ? no() : d; }
      case 'datetime': { const d = new Date(t); return Number.isNaN(+d) ? no() : d.toISOString(); }
      case 'boolean': return /^(true|yes|t|y|1)$/i.test(t) ? true : /^(false|no|f|n|0)$/i.test(t) ? false : no();
      case 'email': return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(t) ? t.toLowerCase() : no();
      case 'enum': return f.options.find((o: Json) => [o.value, o.label].some((x) => x.toLowerCase() === t.toLowerCase()))?.value ?? fail(`bad_value: ${f.key} must be one of: ${f.options.map((o: Json) => o.value).join(', ')}`);
      default: return f.key === 'domain' ? domainOf(t) : t;
    }
  }
  const liveId = (o: string, id: any): string => {
    if (!TBL[o]) fail(`unknown_object: ${o}`);
    let r = db[TBL[o]].get(id); while (r?.merged_into) r = db[TBL[o]].get(r.merged_into);
    return r?.id ?? fail(`not_found: no ${o} with id ${id}`);
  };
  const LISTS: Json = { more_emails: [], more_phones: [] };
  function save(o: string, id: string | null, values: Json, ref: (x: any) => any, protect = false): string {
    const t = TBL[o], cur = id ? db[t].get(id)! : null, std: Json = {}, custom: Json = {};
    if (cur?.archived_at) fail(`not_found: that ${o} is archived`);
    for (const [k, raw] of Object.entries(values ?? {})) {
      const f = fieldsOf(o).find((x) => x.key === k) ?? fail(`unknown_field: ${o} has no field "${k}"`);
      if (f.read_only) fail(`read_only: ${k} is set by the CRM`);
      let v = ref(raw);
      if (v && f.type === 'record') v = liveId(k.replace('_id', ''), v);
      if (v === 'me') v = ownerId;
      if (v && f.type === 'pipeline' && !isId(v)) v = live('pipelines').find((p) => p.name.toLowerCase() === v.toLowerCase())?.id ?? fail(`not_found: no pipeline "${v}"`);
      (f.standard ? std : custom)[k] = f.type === 'stage' ? v || null : check(f, v);
    }
    if (protect && cur) { for (const k of Object.keys(std)) if (cur[k] != null && cur[k] !== '' && !(Array.isArray(cur[k]) && !cur[k].length)) delete std[k]; for (const k of Object.keys(custom)) if (cur.custom[k] != null) delete custom[k]; }
    if (o === 'deal' && (!cur || 'pipeline_id' in std || 'stage_id' in std)) {
      const stages = live('stages').sort((a, b) => a.position - b.position), named = std.stage_id && !isId(std.stage_id);
      let pid = std.pipeline_id ?? (named || !std.stage_id ? cur?.pipeline_id : null), s: Json | undefined;
      const pipes = live('pipelines').sort((a, b) => a.position - b.position);
      if (named) s = pipes.flatMap((p) => stages.filter((x) => x.pipeline_id === p.id)).find((x) => x.name.toLowerCase() === std.stage_id.toLowerCase() && (!pid || x.pipeline_id === pid)) ?? fail(`not_found: no stage "${std.stage_id}" in that pipeline`);
      else if (std.stage_id) s = db.stages.get(std.stage_id);
      else { pid ??= pipes[0].id; s = stages.find((x) => x.pipeline_id === pid); }
      if (!s || (pid && s.pipeline_id !== pid)) fail('bad_stage: that stage belongs to another pipeline');
      Object.assign(std, { pipeline_id: s!.pipeline_id, stage_id: s!.id, status: s!.kind }, s!.id !== cur?.stage_id && { stage_since: now(), closed_at: s!.kind === 'open' ? null : now() });
    }
    if (o === 'company' && !('domain' in std) && std.website && !cur?.domain) std.domain = domainOf(std.website);
    const blank = Object.fromEntries(all('fields').filter((f) => f.object === o && f.standard).map((f) => [f.key, LISTS[f.key] ?? null]));
    const row: Row = cur ? { ...cur, ...std, custom: { ...cur.custom, ...custom } } : { id: uuid(), ...blank, ...((o === 'contact' || o === 'company') && { confirmed_at: null }), ...(o === 'task' && { consent_log: [], task_type: 'todo', priority: 'normal', status: 'pending', assigned_to: ownerId, ...(who.kind !== 'owner' && { source_agent: who.name }) }), ...(o === 'deal' && { currency: settings.currency }),
      ...Object.fromEntries(Object.entries(std).filter(([, v]) => v != null)), custom, created_by: who.name, created_at: now(), updated_at: now(), archived_at: null, merged_into: null };
    for (const [k, v] of Object.entries(row.custom)) if (v == null) delete row.custom[k];
    if (o === 'contact' && row.keep_in_touch_days != null && !(row.keep_in_touch_days >= 1 && row.keep_in_touch_days <= 3650)) fail('bad_value: keep in touch every 1 to 3650 days');
    if (o === 'contact' && ![row.first_name, row.last_name, row.email, row.phone].some(Boolean)) fail('bad_value: a contact needs a name, an email or a phone');
    if ((o === 'company' || o === 'deal') && !row.name) fail('bad_value: it needs a name');
    if (o === 'company' && row.domain && live('companies').some((c) => c.id !== row.id && c.domain === row.domain)) fail('taken: another company already has that domain; use upsert to update it');
    if (o === 'task') {
      if (!row.title) fail('bad_value: a task needs a title');
      row.completed_at = row.status === 'completed' ? row.completed_at ?? now() : null;
      if (row.status === 'snoozed' && !row.snoozed_until) fail('bad_value: a snoozed task needs snoozed_until');
      if (row.status !== 'snoozed') row.snoozed_until = null;
    }
    return put(t, row).id;
  }
  function matches(o: string, v: Json): Json[] {
    const low = (s: any) => (s ?? '').trim().toLowerCase(), em = low(v.email), ph = digits(v.phone), dom = domainOf(v.domain ?? v.website);
    return (o === 'contact' || o === 'company' ? live(TBL[o]) : []).map((r) => {
      const phone = ph.length >= 7 && [r.phone, ...(r.more_phones ?? [])].some((p) => digits(p) === ph);
      const why = o === 'contact' ? (em && [r.email, ...r.more_emails].includes(em) ? 'email' : phone ? 'phone' : v.first_name && v.last_name && low(r.first_name) === low(v.first_name) && low(r.last_name) === low(v.last_name) ? 'name' : null)
        : dom && r.domain === dom ? 'domain' : phone ? 'phone' : low(r.name) === low(v.name) ? 'name' : null;
      return { id: r.id, title: title(o, r.id), same: why, r };
    }).filter((m) => m.same);
  }
  function findMatch(o: string, v: Json): string | null {
    const ms = matches(o, v), low = (s: any) => s?.trim().toLowerCase(), fits = (a: any, b: any) => !a || !b || low(a) === low(b);
    for (const w of o === 'contact' ? ['email', 'phone'] : ['domain', 'phone', 'name']) {
      const hit = ms.filter((m) => m.same === w && (o === 'contact' ? fits(v.first_name, m.r.first_name) && fits(v.last_name, m.r.last_name) : w === 'domain' || !m.r.domain || !(v.domain ?? v.website)));
      if (hit.length === 1) return hit[0].id;
      if (hit.length > 1) fail(`ambiguous_match: ${hit.length} records share this ${w}`);
    }
    return null;
  }
  function setLink(a: Json, b: Json, primary: boolean | null) {
    if (a.object === b.object || !TBL[a.object] || !TBL[b.object]) fail('bad_link: link a contact, company or deal to one of a different kind');
    const ends: Json = { contact_id: null, company_id: null, deal_id: null, [`${a.object}_id`]: a.id, [`${b.object}_id`]: b.id };
    const old = all('links').find((l) => ENDS.every((e) => l[`${e}_id`] === ends[`${e}_id`]));
    const rivals = all('links').filter((l) => l.is_primary && l.id !== old?.id && (ends.deal_id ? l.deal_id === ends.deal_id && !!l.company_id === !!ends.company_id : !l.deal_id && l.contact_id === ends.contact_id));
    if (primary == null && !old) primary = !rivals.length;
    if (primary) for (const l of rivals) put('links', { ...l, is_primary: false });
    if (!old) put('links', { id: uuid(), ...ends, is_primary: !!primary, created_at: now() }); else if (primary != null) put('links', { ...old, is_primary: primary });
  }
  function merge(o: string, keep: string, lose: string) {
    if (o !== 'contact' && o !== 'company') fail('bad_merge: only contacts and companies can be merged');
    if (keep === lose) fail('bad_merge: pick two different records');
    const t = TBL[o], k = db[t].get(keep)!, l = db[t].get(lose)!, col = `${o}_id`, fill: Json = {}, name = title(o, lose);
    if (k.archived_at || l.archived_at) fail('not_found: both records must exist and not be archived');
    for (const f of fieldsOf(o)) if (f.type !== 'list' && flat(k)[f.key] == null && flat(l)[f.key] != null) fill[f.key] = flat(l)[f.key];
    if (o === 'contact') {
      fill.more_emails = [...new Set([l.email, ...k.more_emails, ...l.more_emails])].filter((x) => x && x !== (k.email ?? l.email));
      fill.more_phones = [...new Set([l.phone, ...k.more_phones, ...l.more_phones])].filter((x) => x && digits(x) !== digits(k.phone ?? l.phone));
    }
    put(t, { ...l, archived_at: now(), merged_into: keep }); save(o, keep, fill, (x) => x);
    const was = quiet; quiet = true;
    for (const x of all('links').filter((z) => z[col] === lose)) { const other = ENDS.find((e) => e !== o && x[`${e}_id`])!; drop('links', x.id); setLink({ object: o, id: keep }, { object: other, id: x[`${other}_id`] }, null); }
    for (const x of all('tasks').filter((z) => z[col] === lose)) put('tasks', { ...x, [col]: keep });
    for (const x of all('activity_links').filter((z) => z.object === o && z.object_id === lose)) put('activity_links', { ...x, id: uuid(), object_id: keep });
    for (const x of all('segment_members').filter((z) => z.record_id === lose)) join(x.segment_id, keep);
    if (o === 'contact') for (const x of live('relations').filter((z) => [z.contact_id, z.other_id].includes(lose))) {
      const other = x.contact_id === lose ? x.other_id : x.contact_id;
      put('relations', other === keep || pairOf(keep, other) ? { ...x, archived_at: now() } : { ...x, contact_id: x.contact_id === lose ? keep : x.contact_id, other_id: x.other_id === lose ? keep : x.other_id });
    }
    if (o === 'contact') for (const x of live('dates').filter((z) => z.contact_id === lose)) put('dates', dateOf(keep, x.what) ? { ...x, archived_at: now() } : { ...x, contact_id: keep });
    const theirs = (bot: string, id: string) => live('follows').find((f) => f.bot_id === bot && f.object === o && f.record_id === id);
    for (const x of live('follows').filter((f) => f.object === o && f.record_id === lose)) put('follows', theirs(x.bot_id, keep) ? { ...x, archived_at: now() } : { ...x, record_id: keep });
    quiet = was; activity('merged', title(o, keep), null, { object: o, from: name, from_id: lose }, [{ object: o, id: keep }]);
  }

  // ------------------------------------------------------------ calls: 20261231010000_calls.sql
  function consentOp(op: Op, ref: (x: any) => any): Json {
    if (who.kind !== 'owner') fail('not_allowed: only the owner records consent');
    if (!['asked', 'agreed', 'refused', 'withdrawn'].includes(op.state)) fail('bad_value: state is asked, agreed, refused or withdrawn');
    const id = liveId('task', ref(op.id)), t = db.tasks.get(id)!;
    if (t.archived_at) fail('not_found: that task is archived');
    put('tasks', { ...t, consent: op.state, consent_log: [...t.consent_log, { state: op.state, at: now(), by: who.name }] });
    const c = db.contacts.get(t.contact_id);
    if (op.state !== 'asked' && c && !c.archived_at) put('contacts', { ...c, recording_consent: ({ agreed: 'yes', refused: 'no', withdrawn: 'withdrawn' } as Json)[op.state] });
    return { object: 'task', id };
  }
  function followOp(op: Op, ref: (x: any) => any): Json {
    const o = op.object as string; let name: string | undefined = op.bot?.trim() || undefined;
    if (!(ENDS as readonly string[]).includes(o)) fail('bad_value: a bot follows a contact, a company or a deal');
    if (who.kind === 'bot') { if (name && name.toLowerCase() !== who.name.toLowerCase()) fail('not_allowed: a bot can only follow for itself'); name = who.name; }
    if (!name) fail('bad_value: say which bot, with "bot"');
    const bot = all('bots').find((b) => b.name.toLowerCase() === name!.toLowerCase() && !b.revoked_at) ?? fail(`not_found: there is no bot "${name}"`);
    const id = liveId(o, ref(op.id)), old = live('follows').find((f) => f.bot_id === bot.id && f.object === o && f.record_id === id);
    if (op.op === 'unfollow') { if (!old) fail('not_found: that bot is not following it'); put('follows', { ...old!, archived_at: now() }); return { follow: old!.id }; }
    return { follow: (old ?? put('follows', { id: uuid(), bot_id: bot.id, object: o, record_id: id, created_by: who.name, created_at: now(), archived_at: null })).id };
  }
  const followersOf = (o: string, id: string) => live('follows').filter((f) => f.object === o && f.record_id === id).map((f) => db.bots.get(f.bot_id)!).filter((b) => !b.revoked_at).map((b) => b.name as string).sort();
  /** Who hears how a task went, as crm.task_bots does. The demo's bots never collect. */
  function whoHears(t: Json): Json[] {
    const companies = [t.company_id, ...all('links').filter((l) => l.contact_id === t.contact_id && t.contact_id && l.company_id).map((l) => l.company_id)];
    const named = (t.report_to ?? []).map((x: string) => x.toLowerCase());
    const follows = (b: Row) => live('follows').some((f) => f.bot_id === b.id && ((f.object === 'contact' && f.record_id === t.contact_id) || (f.object === 'company' && companies.includes(f.record_id)) || (f.object === 'deal' && f.record_id === t.deal_id)));
    return all('bots').filter((b) => !b.revoked_at).flatMap((b): Json[] => {
      const why = b.name === t.source_agent ? 'assigned' : named.includes(b.name.toLowerCase()) ? 'named' : follows(b) ? 'following' : '';
      return why ? [{ bot: b.name, why, ...(t.status === 'completed' && { sent_at: t.completed_at }) }] : [];
    }).sort((a, b) => (a.bot < b.bot ? -1 : 1));
  }

  // ------------------------------------------------------------ how people are related: 20261226220700_keeping_in_touch.sql
  const pairOf = (a: string, b: string) => live('relations').find((r) => (r.contact_id === a && r.other_id === b) || (r.contact_id === b && r.other_id === a));
  function relation(op: Op, ref: (x: any) => any): Json {
    const a = liveId('contact', ref(op.contact)), b = liveId('contact', ref(op.other)), old = pairOf(a, b), ends = [brief('contact', a)!, brief('contact', b)!], what = op.what?.trim(), back = op.back?.trim() || BACKS[what?.toLowerCase()] || null;
    if (a === b) fail('bad_link: pick two different people');
    if (op.op === 'unrelate') { if (!old) fail('not_found: those two are not related here'); put('relations', { ...old!, archived_at: now() } as Row); activity('unlinked', null, null, { ends }, ends); return { relation: old!.id }; }
    if (!what || what.length > 60 || (back?.length ?? 0) > 60) fail('bad_value: say in "what" who the other person is to them, such as "Sister"');
    const r = put('relations', { ...(old ?? { id: uuid(), created_by: who.name, created_at: now(), archived_at: null }), contact_id: a, other_id: b, what, back } as Row);
    if (!old) activity('linked', null, null, { ends, what }, ends);
    return { relation: r.id };
  }
  const relationsOf = (id: string) => live('relations').filter((r) => [r.contact_id, r.other_id].includes(id)).map((r) => { const mine = r.contact_id === id, o = mine ? r.other_id : r.contact_id; return { id: o, title: title('contact', o), is: mine ? r.what : r.back ?? `${r.what} of` }; }).filter((x) => !db.contacts.get(x.id)?.archived_at).sort((x, y) => (x.title!.toLowerCase() < y.title!.toLowerCase() ? -1 : 1));
  // ------------------------------------------------------------ dates that matter: 20261227050000_dates_and_pipelines.sql
  const dateOf = (contact: string, what: string) => live('dates').find((d) => d.contact_id === contact && d.what.toLowerCase() === what.toLowerCase());
  function dateOp(op: Op, ref: (x: any) => any): Json {
    const contact = liveId('contact', ref(op.contact)), what = op.what?.trim(); if (!what || what.length > 60) fail('bad_value: say in "what" which date it is, such as "Wedding anniversary"');
    const old = dateOf(contact, what), gone = op.op === 'remove_date', on = gone ? null : op.on;
    if (gone && !old) fail(`not_found: that contact has no date called "${what}"`);
    if (!gone && (!/^\d{4}-\d\d-\d\d$/.test(on ?? '') || new Date(`${on}T12:00:00Z`).toJSON()?.slice(0, 10) !== on)) fail('bad_value: give "on" as a date, like 2014-06-12');
    const d = put('dates', gone ? { ...old!, archived_at: now() } : { ...(old ?? { id: uuid(), created_by: who.name, created_at: now(), archived_at: null }), contact_id: contact, what, on_date: on, yearly: op.yearly ?? true } as Row);
    if ((old?.on_date ?? null) !== on) activity('updated', title('contact', contact), null, { changes: [{ field: 'date', label: what, from: old?.on_date ?? null, to: on }] }, [{ object: 'contact', id: contact }]);
    return { date: d.id };
  }
  // 20261227060000_messages.sql
  function checkLog(op: Op) {
    const kind = op.kind ?? 'note', net = op.network?.trim();
    if (!AUTHORED.includes(kind)) fail('bad_value: kind must be note, call, email, meeting, text or social');
    if (kind === 'social' && !net) fail('bad_value: say in "network" where the message was, such as WhatsApp');
    if (net != null && kind !== 'social') fail('bad_value: only a social message has a network');
    if (net?.length > 40) fail('bad_value: the name of the network is too long');
    if (op.direction != null && !['in', 'out'].includes(op.direction)) fail('bad_value: direction is "in" (from them) or "out" (to them)');
  }
  function touch() {
    const last = (id: string): string | null => { const ids = new Set(all('activity_links').filter((l) => l.object === 'contact' && l.object_id === id).map((l) => l.activity_id)); return all('activities').filter((a) => ids.has(a.id) && !a.retracted_at && (MET.includes(a.kind) || (a.kind === 'task_completed' && MET.includes(a.data.task_type)))).map((a) => a.at).sort().at(-1) ?? null; };
    const day = (b: string, y: number) => (b.slice(5) === '02-29' && new Date(y, 1, 29).getMonth() !== 1 ? `${y}-02-28` : `${y}${b.slice(4)}`), year = Number(today().slice(0, 4));
    const due = live('contacts').filter((c) => c.keep_in_touch_days).map((c) => ({ c, last_at: last(c.id) })).map((x) => ({ ...x, late: Date.now() - +new Date(x.last_at ?? x.c.created_at) - x.c.keep_in_touch_days * 864e5 })).filter((x) => x.late > 0).sort((x, y) => y.late - x.late);
    const coming = live('dates').filter((d) => !db.contacts.get(d.contact_id)?.archived_at).map((d) => {
      const first = Number(d.on_date.slice(0, 4)), y = d.yearly ? Math.max(year, first) : first, at = d.yearly && day(d.on_date, y) < today() ? y + 1 : y;
      return { id: d.contact_id, title: title('contact', d.contact_id), phone: db.contacts.get(d.contact_id)?.phone ?? null, what: d.what, on: day(d.on_date, at), years: at - first };
    }).filter((x) => x.on >= today() && x.on <= today(14)).sort((x, y) => (x.on < y.on ? -1 : 1));
    return { dates: coming, birthdays: live('contacts').filter((c) => c.birthday).map((c) => { const y = day(c.birthday, year) < today() ? year + 1 : year; return { id: c.id, title: title('contact', c.id), phone: c.phone ?? null, on: day(c.birthday, y), turns: y - Number(c.birthday.slice(0, 4)) }; }).filter((x) => x.on <= today(14)).sort((x, y) => (x.on < y.on ? -1 : 1)),
      due_total: due.length, due: due.slice(0, 20).map(({ c, last_at }) => ({ id: c.id, title: title('contact', c.id), phone: c.phone ?? null, every: c.keep_in_touch_days, last_at })) };
  }

  // ------------------------------------------------------------ operations
  const options = (list: any) => { if (!Array.isArray(list) || !list.length) fail('bad_options: a dropdown needs a list of options'); return list.map((x: any) => (typeof x === 'object' ? { value: x.value, label: x.label ?? x.value } : { value: slug(x), label: x.trim() })); };
  const get = (t: string, id: any) => db[t].get(id) ?? fail('not_found: there is no such item');
  const stageKind = (n: string, sales = true) => ((sales ? /^(closed )?won$/i : /^(done|finished|completed|won)$/i).test(n) ? 'won' : (sales ? /^(closed )?lost$/i : /^(dropped|stopped|cancell?ed|lost)$/i).test(n) ? 'lost' : 'open');
  const itemOf = (op: Op): string | null => { const w = op.item?.trim() || null; if (w?.length > 30) fail('bad_value: "item" is one word for what is in it, such as Project, up to 30 letters'); return w; };
  const stamp = () => ({ created_at: now(), archived_at: null });
  function runOp(op: Op, ref: (x: any) => any): Json {
    const o = op.object as string, made = (id: string, created: boolean, dup: Json[] = []) => ({ object: o, id, created, ...(dup.length && { possible_duplicates: dup.map(({ r: _, ...m }) => m) }) });
    switch (op.op) {
      case 'create': { const dup = matches(o, op.values); return made(save(o, null, op.values, ref), true, dup); }
      case 'update': return made(save(o, liveId(o, ref(op.id)), op.values, ref, op.keep_existing), false);
      case 'upsert': { const id = findMatch(o, op.values), dup = id ? [] : matches(o, op.values); return made(save(o, id, op.values, ref, op.keep_existing), !id, dup); }
      case 'archive': { const id = liveId(o, ref(op.id)); put(TBL[o], { ...get(TBL[o], id), archived_at: now() }); return { object: o, id }; }
      case 'restore': { const id = liveId(o, op.id); put(TBL[o], { ...get(TBL[o], id), archived_at: null }); return { object: o, id }; }
      case 'merge': {
        const keep = liveId(o, op.keep), was = db[TBL[o]]?.get(keep)?.confirmed_at; merge(o, keep, liveId(o, op.lose));
        // filling gaps from a duplicate is not the same as checking them
        if (!same(db[TBL[o]].get(keep)!.confirmed_at, was)) put(TBL[o], { ...db[TBL[o]].get(keep)!, confirmed_at: was });
        return { object: o, id: op.keep };
      }
      case 'confirm': return confirmOp(op, ref);
      case 'consent': return consentOp(op, ref);
      case 'follow': case 'unfollow': return followOp(op, ref);
      case 'link': setLink({ object: op.a.object, id: liveId(op.a.object, ref(op.a.id)) }, { object: op.b.object, id: liveId(op.b.object, ref(op.b.id)) }, op.primary ?? null); return {};
      case 'relate': case 'unrelate': return relation(op, ref);
      case 'set_date': case 'remove_date': return dateOp(op, ref);
      case 'unlink': { const l = all('links').find((x) => x[`${op.a.object}_id`] === op.a.id && x[`${op.b.object}_id`] === op.b.id) ?? fail('not_found: those records are not linked'); drop('links', l.id); return {}; }
      case 'log': checkLog(op); if (!op.text?.trim() && !(op.kind !== 'note' && op.outcome)) fail(`bad_value: a ${op.kind ?? 'note'} needs text`);
        return { activity: activity(op.kind ?? 'note', op.title ?? null, op.text ?? null, copy({ outcome: op.outcome, minutes: op.minutes, source_url: op.source_url, direction: op.direction, network: op.network?.trim() }), op.on.map((x: Json) => ({ object: x.object, id: liveId(x.object, ref(x.id)) })), op.at) };
      case 'retract': put('activities', { ...get('activities', op.id), retracted_at: now() }); return { activity: op.id };
      case 'complete_task': {
        const id = liveId('task', ref(op.id)); save('task', id, copy({ status: 'completed', outcome: op.outcome, next_step: op.next_step, next_date: op.next_date }), ref);
        const t = get('tasks', id); if (op.text?.trim()) activity(t.task_type === 'todo' ? 'note' : t.task_type, t.title, op.text, copy({ outcome: op.outcome }), taskEnds(t));
        return { object: 'task', id };
      }
      case 'create_field': {
        const key = op.key ?? slug(op.label ?? ''); if (!key) fail('bad_value: a field needs a label');
        if (all('fields').some((f) => f.object === o && f.key === key)) fail(`taken: ${o} already has a field "${key}"`);
        put('fields', { id: uuid(), object: o, key, label: op.label ?? key, type: op.type ?? 'text', options: op.type === 'enum' ? options(op.options) : [], standard: false, read_only: false, position: Math.max(0, ...fieldsOf(o).map((f) => f.position)) + 1, ...stamp() });
        return { field: key, object: o };
      }
      case 'update_field': case 'archive_field': {
        const f = all('fields').find((x) => x.object === o && x.key === op.key) ?? fail(`not_found: ${o} has no field "${op.key}"`);
        if (op.op === 'archive_field') { if (f.standard) fail('locked: built-in fields cannot be archived'); put('fields', { ...f, archived_at: now() }); return { field: op.key }; }
        const next = op.options ? options(op.options) : f.options, gone = f.options.find((x: Json) => !next.some((y: Json) => y.value === x.value) && live(TBL[o]).some((r) => flat(r)[f.key] === x.value));
        if (gone) fail(`in_use: some records still have "${gone.label}"; change them first`);
        put('fields', { ...f, label: op.label ?? f.label, options: next }); return { field: op.key };
      }
      case 'create_pipeline': {
        const sales = op.sales ?? true, item = itemOf(op), p = put('pipelines', { id: uuid(), name: op.name, position: db.pipelines.size + 1, sales, item, ...stamp() });
        const stages = ((op.stages ?? (sales ? ['New', 'In progress'] : ['Idea', 'Under way'])) as (string | Json)[]).map((x): Json => (typeof x === 'string' ? { name: x, kind: stageKind(x, sales) } : { kind: 'open', ...x }));
        for (const [kind, name] of [['won', sales ? 'Won' : 'Done'], ['lost', sales ? 'Lost' : 'Dropped']]) if (!stages.some((x) => x.kind === kind)) stages.push({ name, kind });
        stages.forEach(({ name, kind }, i) => put('stages', { id: uuid(), pipeline_id: p.id, name, kind, position: i + 1, ...stamp() })); return { id: p.id };
      }
      case 'update_pipeline': { put('pipelines', { ...get('pipelines', op.id), ...(op.name && { name: op.name }), ...(op.sales != null && { sales: op.sales }), ...('item' in op && { item: itemOf(op) }) }); (op.stage_order as string[] | undefined)?.forEach((id, i) => put('stages', { ...get('stages', id), position: i + 1 })); return { id: op.id }; }
      case 'archive_pipeline':
        if (live('deals').some((d) => d.pipeline_id === op.id)) fail('in_use: move or archive its deals first');
        if (live('pipelines').length < 2) fail('locked: keep at least one pipeline');
        put('pipelines', { ...get('pipelines', op.id), archived_at: now() }); return {};
      case 'create_stage': {
        const mine = live('stages').filter((s) => s.pipeline_id === op.pipeline_id), at = Math.max(0, ...mine.filter((s) => s.kind === 'open').map((s) => s.position)) + 1;
        for (const s of mine) if (s.position >= at) put('stages', { ...s, position: s.position + 1 });
        return { id: put('stages', { id: uuid(), pipeline_id: op.pipeline_id, name: op.name, kind: op.kind ?? 'open', position: at, ...stamp() }).id };
      }
      case 'update_stage': put('stages', { ...get('stages', op.id), name: op.name }); return {};
      case 'archive_stage': {
        const s = get('stages', op.id); if (live('deals').some((d) => d.stage_id === s.id)) fail('in_use: move its deals to another stage first');
        if (live('stages').filter((x) => x.pipeline_id === s.pipeline_id && x.kind === s.kind).length < 2) fail('locked: a pipeline needs at least one open, one won and one lost stage');
        put('stages', { ...s, archived_at: now() }); return {};
      }
      case 'import': return runImport(op);
      case 'create_segment': case 'update_segment': case 'archive_segment': case 'segment_add': case 'segment_remove': return segmentOp(op, ref);
      case 'create_workflow': case 'update_workflow': case 'start_workflow': case 'pause_workflow': case 'archive_workflow': return workflowOp(op, ref);
      case 'create_template': case 'update_template': case 'archive_template': case 'create_email': case 'update_email': case 'approve_email': case 'mark_sent': case 'archive_email': return emailOp(op, ref);
      case 'create_booking_page': case 'update_booking_page': case 'open_booking_page': case 'close_booking_page': case 'archive_booking_page': return pageOp(op, ref);
      default: return fail(`unknown_op: ${op.op}`);
    }
  }

  // ------------------------------------------------------------ segments
  const segment = (x: any) => live('segments').find((s) => s.id === x) ?? live('segments').find((s) => s.name.toLowerCase() === String(x).trim().toLowerCase()) ?? fail(`not_found: no segment "${x}"`);
  const join = (s: string, id: string) => { if (all('segment_members').some((m) => m.segment_id === s && m.record_id === id)) return 0; put('segment_members', { id: uuid(), segment_id: s, record_id: id }); return 1; };
  const members = (s: Json) => live(TBL[s.object]).filter((r) => passes(s.object, r, { segment: s.id }));
  /** Refuses rules that cannot run, or that lead back to where they started. */
  const tryRules = (o: string, f: Json | undefined, seen: string[] = []): void => {
    for (const x of f?.and ?? f?.or ?? []) tryRules(o, x, seen);
    if (f?.not) tryRules(o, f.not, seen);
    if (f?.field) typeOf(o, f.field);
    if (f?.segment) { const s = segment(f.segment); if (s.object !== o) fail(`bad_filter: the segment "${s.name}" holds another kind of record`); if (seen.includes(s.id)) fail('bad_filter: too deep'); if (s.kind === 'active') tryRules(o, s.filter, [...seen, s.id]); }
  };
  const addSegment = (o: string, name: string, kind: string, filter: Json | null) => {
    if (live('segments').some((s) => s.object === o && s.name.toLowerCase() === name.trim().toLowerCase())) fail('taken: there is already a segment with that name');
    return put('segments', { id: uuid(), object: o, name: name.trim(), kind, filter, created_by: who.name, ...stamp() });
  };
  function segmentOp(op: Op, ref: (x: any) => any): Json {
    const rules = op.filter && Object.keys(op.filter).length > 0; let s: Row, n = 0;
    if (op.op === 'create_segment') {
      const o = op.object ?? 'contact', kind = op.kind ?? (op.filter ? 'active' : 'static');
      if (kind === 'active' && !rules) fail('bad_filter: an active segment needs at least one rule');
      tryRules(o, op.filter); s = addSegment(o, op.name, kind, kind === 'active' ? op.filter : null);
      if (kind === 'static' && rules) for (const r of live(TBL[o]).filter((x) => passes(o, x, op.filter))) join(s.id, r.id);
    } else s = segment(ref(op.id));
    if (op.op === 'update_segment') {
      if (op.filter && s.kind === 'static') fail('bad_value: a static segment has no rules; add or remove records instead');
      if (op.filter && !rules) fail('bad_filter: an active segment needs at least one rule');
      if (op.name && live('segments').some((x) => x.id !== s.id && x.object === s.object && x.name.toLowerCase() === op.name.trim().toLowerCase())) fail('taken: there is already a segment with that name');
      s = put('segments', { ...s, name: op.name?.trim() ?? s.name, filter: op.filter ?? s.filter }); tryRules(s.object, { segment: s.id });
    }
    if (op.op === 'archive_segment') {
      if ([...live('segments').filter((x) => x.id !== s.id).map((x) => x.filter), ...all('views').map((v) => v.definition), ...live('workflows'), ...live('emails').filter((e) => e.state === 'draft')].some((x) => JSON.stringify(x ?? '').includes(s.id))) fail(`in_use: another segment, a saved view, a workflow or an email draft uses "${s.name}"`);
      put('segments', { ...s, archived_at: now() });
    }
    if (op.records) {
      if (s.kind !== 'static') fail(`bad_value: "${s.name}" fills itself from its rules; records cannot be added or removed by hand`);
      for (const x of op.records) {
        const id = liveId(s.object, ref(x));
        if (op.op !== 'segment_remove') n += join(s.id, id); else for (const m of all('segment_members').filter((z) => z.segment_id === s.id && z.record_id === id)) { drop('segment_members', m.id); n++; }
      }
    }
    return { segment: s.id, id: s.id, changed: n };
  }

  // ------------------------------------------------------------ emails: the same rules as 20261226220500_emails.sql
  const tryEmail = (subject?: string | null, body?: string | null, preview?: string | null) => {
    if (/[\r\n]/.test(subject ?? '')) fail('bad_value: a subject is one line');
    if ((subject ?? '').length > 500 || (preview ?? '').length > 500 || (body ?? '').length > 50000) fail('bad_value: that text is too long');
    for (const t of [subject, body, preview]) fill(t ?? undefined, 'contact');
  };
  function emailWho(given: string[], segs: string[]) {
    const people = given.map((x) => liveId('contact', x)); // follows a merge
    const one = people.length === 1 && !segs.length, taken = new Set<string>(), out: Json[] = [];
    const who_ = live('contacts').filter((c) => people.includes(c.id) || segs.some((s) => passes('contact', c, { segment: s }))).sort((a, b) => +people.includes(b.id) - +people.includes(a.id));
    for (const c of who_) {
      const why = !c.email ? 'no_address' : c.no_group_email && !one ? 'opted_out' : taken.has(c.email) ? 'same_address' : null;
      if (!why) taken.add(c.email); out.push({ contact_id: c.id, title: title('contact', c.id), address: c.email, why });
    }
    return out.sort((a, b) => (a.title.toLowerCase() < b.title.toLowerCase() ? -1 : 1));
  }
  function emailOp(op: Op, ref: (x: any) => any): Json {
    const word = (v: any) => (v == null ? undefined : String(v).trim()), given = (o: Json) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
    const template = (x: any) => live('templates').find((t) => t.id === x || t.name.toLowerCase() === String(x).trim().toLowerCase()) ?? fail(`not_found: no template "${x}"`);
    const named = (n: any, not?: string) => { if (!word(n)) fail('bad_value: it needs a name'); if (live('templates').some((x) => x.id !== not && x.name.toLowerCase() === word(n)!.toLowerCase())) fail('taken: there is already a template with that name'); return word(n)!; };
    if (/_template$/.test(op.op)) {
      if (op.op !== 'archive_template') tryEmail(op.subject, op.body);
      if (op.op === 'create_template') { const t = put('templates', { id: uuid(), name: named(op.name), subject: word(op.subject) ?? '', body: op.body ?? '', created_by: who.name, created_at: now(), archived_at: null }); return { template: t.id, id: t.id }; }
      const t = template(ref(op.id)); put('templates', op.op === 'archive_template' ? { ...t, archived_at: now() } : { ...t, ...given({ name: op.name != null ? named(op.name, t.id) : undefined, subject: word(op.subject), body: op.body ?? undefined }) }); return { template: t.id, id: t.id };
    }
    const people = op.to && [...new Set(op.to.map((x: any) => liveId('contact', ref(x))))], segments = op.segments && [...new Set(op.segments.map((x: any) => segment(ref(x)).id))] as string[] | undefined;
    if (segments?.some((x: string) => db.segments.get(x)!.object !== 'contact')) fail('bad_value: an email goes to a segment of contacts');
    if (word(op.reply_to) && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(word(op.reply_to)!)) fail('bad_value: reply_to must be an email address');
    tryEmail(op.subject, op.body, op.preview_text);
    if (op.op === 'create_email') {
      const t = op.template != null ? template(ref(op.template)) : null;
      const e = put('emails', { id: uuid(), subject: word(op.subject) ?? t?.subject ?? '', body: op.body ?? t?.body ?? '', preview_text: op.preview_text ?? null, sender_name: op.sender_name ?? null, reply_to: word(op.reply_to) || null, people: people ?? [], segments: segments ?? [], state: 'draft', approved_at: null, created_by: who.name, created_at: now(), archived_at: null });
      return { email: e.id, id: e.id, state: 'draft' };
    }
    const e = live('emails').find((x) => x.id === ref(op.id)) ?? fail('not_found: no such email');
    if (op.op === 'update_email') {
      if (e.state !== 'draft') fail('locked: this email was approved. Undo the approval to change it');
      if (who.kind !== 'owner' && changes.some((c) => c.id !== deciding && ['pending', 'failed'].includes(c.status) && c.ops.some((o: Op) => o.op === 'approve_email' && o.id === e.id))) fail('locked: the owner is deciding about this email. Withdraw that change first');
      put('emails', { ...e, ...given({ subject: word(op.subject), body: op.body ?? undefined, preview_text: op.preview_text, sender_name: op.sender_name, reply_to: op.reply_to === undefined ? undefined : word(op.reply_to) || null, people, segments }) });
    } else if (op.op === 'approve_email') {
      if (e.state !== 'draft') fail('already_decided: this email was approved before'); if (!e.subject.trim() || !e.body.trim()) fail('bad_value: an email needs a subject and a text');
      const w = emailWho(e.people, e.segments).filter((x) => !x.why); if (!w.length) fail('bad_value: nobody would get this email'); if (w.length > 2000) fail('too_many: at most 2000 people in one email');
      for (const x of w) put('email_people', { id: uuid(), email_id: e.id, contact_id: x.contact_id, address: x.address, subject: fill(e.subject, 'contact', x.contact_id), body: fill(e.body, 'contact', x.contact_id), state: 'waiting', at: null });
      put('emails', { ...e, state: 'ready', approved_at: now() }); return { email: e.id, id: e.id, state: 'ready', people: w.length };
    } else if (op.op === 'mark_sent') {
      const id = liveId('contact', ref(op.contact)), q = all('email_people').find((x) => x.email_id === e.id && x.state === 'waiting' && liveId('contact', x.contact_id) === id) ?? fail('not_found: that person is not waiting for this email');
      put('email_people', { ...q, state: op.skip ? 'skipped' : 'sent', at: now() }); if (!op.skip) activity('email', q.subject, q.body, { direction: 'out', email_id: e.id }, [{ object: 'contact', id }]);
    } else put('emails', { ...e, archived_at: now() });
    return { email: e.id, id: e.id };
  }

  // ------------------------------------------------------------ booking pages: the same rules as 20261226220600_meetings.sql
  const findPage = (x: any) => live('booking_pages').find((b) => b.id === x || b.slug === String(x).trim().toLowerCase()) ?? fail(`not_found: no booking page "${x}"`);
  const PAGE = ['name', 'slug', 'minutes', 'hours', 'notice_hours', 'days_ahead', 'gap', 'place', 'intro'];
  function pageOp(op: Op, ref: (x: any) => any): Json {
    const { op: what, id, ref: _, ...vals } = op as Json; if (Object.keys(vals).some((k) => !PAGE.includes(k))) fail('unknown_field: a booking page has name, slug, minutes, hours, notice_hours, days_ahead, gap, place and intro');
    if (vals.slug) vals.slug = vals.slug.trim().toLowerCase(); if (vals.name) vals.name = vals.name.trim();
    const old = what === 'create_booking_page' ? { id: uuid(), minutes: 30, hours: [], notice_hours: 4, days_ahead: 30, gap: 0, place: null, intro: null, state: 'closed', created_by: who.name, created_at: now(), archived_at: null } as Json : findPage(ref(id));
    if (what === 'update_booking_page' && who.kind !== 'owner' && (old.state === 'open' || changes.some((c) => c.id !== deciding && ['pending', 'failed'].includes(c.status) && c.ops.some((o: Op) => o.op === 'open_booking_page' && [old.id, old.slug].includes(String(o.id).trim().toLowerCase()))))) fail('locked: this page is open, or the owner is deciding whether to open it. Close it or withdraw that change first');
    const b = { ...old, ...(/^(create|update)/.test(what) && vals), ...(what === 'open_booking_page' && { state: 'open' }), ...(/^(close|archive)/.test(what) && { state: 'closed' }), ...(what === 'archive_booking_page' && { archived_at: now() }) } as Row;
    const whole = (k: string, min: number, max: number) => Number.isInteger(b[k]) && b[k] >= min && b[k] <= max;
    if (!b.name || b.name.length > 100 || !/^[a-z0-9][a-z0-9-]{1,48}$/.test(b.slug ?? '') || !whole('minutes', 5, 480) || !whole('notice_hours', 0, 720) || !whole('days_ahead', 1, 365) || !whole('gap', 0, 240)) fail('bad_value: check the name, the address and the numbers');
    if (!Array.isArray(b.hours) || !b.hours.length || b.hours.length > 30) fail('bad_value: hours must be a list like [{"day":1,"from":"09:00","to":"17:00"}], where 1 is Monday');
    for (const h of b.hours) if (!/^[1-7]$/.test(String(h.day)) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(h.from ?? '') || !/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(h.to ?? '') || h.from >= h.to) fail('bad_value: hours need a day from 1 (Monday) to 7, and times such as "from":"09:00","to":"17:00"');
    if (live('booking_pages').some((x) => x.id !== b.id && x.slug === b.slug)) fail('taken: another booking page has that address');
    put('booking_pages', b); return { booking_page: b.id, id: b.id, state: b.state };
  }
  function freeTimes(b: Json, from?: string, days = 14): string[] {
    const out = new Set<number>(), first = from && from > today() ? from : today(), min = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    const busy = live('tasks').filter((t) => t.task_type === 'meeting' && t.status !== 'completed' && t.due_at).map((t) => [+new Date(t.due_at) - b.gap * 6e4, +new Date(t.due_at) + ((t.minutes ?? 30) + b.gap) * 6e4]);
    for (let i = 0; i < days; i++) {
      const d = new Date(`${first}T00:00:00`); d.setDate(d.getDate() + i); if (localDay(d) > today(b.days_ahead)) break;
      for (const h of b.hours.filter((x: Json) => Number(x.day) === (d.getDay() || 7))) for (let m = min(h.from); m + b.minutes <= min(h.to); m += b.minutes) {
        const at = +new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, m);
        if (at >= Date.now() + b.notice_hours * 36e5 && !busy.some(([s, e]) => s < at + b.minutes * 6e4 && e > at)) out.add(at);
      }
    }
    return [...out].sort((x, y) => x - y).map((x) => new Date(x).toISOString());
  }
  function book(slug: string, action: string, a: Json): Json {
    const b = live('booking_pages').find((x) => x.slug === slug.toLowerCase() && x.state === 'open') ?? fail('not_found: this booking page is closed');
    if (action === 'page') return { name: b.name, intro: b.intro, minutes: b.minutes, last_day: today(b.days_ahead), today: today(), times: freeTimes(b, a.from, 14) };
    const name = (a.name ?? '').trim().replace(/\s+/g, ' '), em = (a.email ?? '').trim().toLowerCase(), ph = a.phone?.trim() || null, note = a.note?.trim() || null, by = `Booking page: ${b.name}`;
    if (!name || name.length > 100 || name.startsWith('$')) fail('bad_value: enter your name'); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) fail('bad_value: enter your email address');
    if (ph && !/^[0-9+() .x-]{1,40}$/.test(ph)) fail('bad_value: enter a phone number, or leave it empty'); if (note && note.length > 1000) fail('bad_value: keep the note under 1,000 letters');
    const at = new Date(a.at); if (Number.isNaN(+at) || !freeTimes(b, localDay(at), 1).includes(at.toISOString())) fail('taken: that time is no longer free. Pick another one');
    if (changes.filter((c) => c.by?.startsWith('Booking page: ') && Date.now() - +new Date(c.created_at) < 36e5).length >= 20
      || live('tasks').filter((t) => t.source_agent?.startsWith('Booking page: ') && t.status === 'pending' && t.due_at > now() && live('contacts').some((c) => c.id === t.contact_id && c.email === em)).length >= 3) fail('busy: no more bookings can be made right now. Try again later');
    const known = live('contacts').find((c) => c.email === em) ?? live('contacts').find((c) => c.more_emails?.includes(em)), [first_, ...rest] = name.split(' ');
    submit([...(known ? [] : [{ op: 'create', object: 'contact', ref: 'who', values: copy({ first_name: first_, last_name: rest.join(' ') || undefined, email: em, phone: ph ?? undefined, source: 'Booking page' }) }]),
      { op: 'create', object: 'task', values: { title: `${b.name} with ${name}`, task_type: 'meeting', due_at: at.toISOString(), minutes: b.minutes, place: b.place, contact_id: known?.id ?? '$who', description: [`Booked by ${name}`, em, ph, note].filter(Boolean).join('\n') } }], { reason: `Booked on the page "${b.name}"` }, undefined, by);
    return { ok: true, at: at.toISOString(), minutes: b.minutes, name: b.name, place: b.place };
  }

  // ------------------------------------------------------------ workflows: the same steps as 20261226220400_workflows.sql
  const runs: Json[] = [], inside = new Map<string, Set<string>>();
  let running = false, depth = 0;
  const linkedId = (o: string, id: string, other: string): string | undefined => (o === other ? id : neighbours(o, id, other)[0]?.id);
  const say = (f: Json, v: any): string | null => {
    if (v == null || v === '' || (Array.isArray(v) && !v.length)) return null;
    const long = { month: 'long', day: 'numeric', year: 'numeric' } as const;
    switch (f.type) {
      case 'enum': return f.options.find((o: Json) => o.value === v)?.label ?? String(v);
      case 'list': return v.join(', ');
      case 'stage': return db.stages.get(v)?.name; case 'pipeline': return db.pipelines.get(v)?.name; case 'user': return 'You';
      case 'date': return new Date(`${v}T12:00:00`).toLocaleDateString('en-US', long);
      case 'datetime': return new Date(v).toLocaleString('en-US', { ...long, hour: 'numeric', minute: '2-digit' }).replace(' at ', ', ');
      case 'boolean': return v ? 'Yes' : 'No';
      case 'currency': return Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\.00$/, '');
      default: return String(v);
    }
  };
  /** Puts the record's own values where a text says {{first_name}}. Without a record it only checks the names. */
  function fill(t: string | undefined, o: string, id?: string): string | undefined {
    const bare = t?.replace(/\{\{\s*([a-z0-9_]+)(?:\.([a-z0-9_]+))?\s*(?:\|([^{}]*))?\}\}/g, (whole, a: string, b?: string, or?: string) => {
      const on = b ? a : o, k = b ?? a; if (!TBL[on] || (on === 'task' && o !== 'task')) fail(`bad_text: "${whole}" is not something this can fill in`);
      const f = on === 'contact' && k === 'name' ? null : fieldsOf(on).find((x) => x.key === k && x.type !== 'record') ?? fail(`bad_text: ${on} has no field "${k}"`);
      const rid = id && linkedId(o, id, on); return (rid ? (f ? say(f, flat(db[TBL[on]].get(rid)!)[k]) : title(on, rid)) : null) ?? or?.trim() ?? '';
    });
    if (!id && bare?.includes('{{')) fail('bad_text: write a field as {{first_name}} or {{company.name}}');
    return bare;
  }
  const waitOf = (s: Json) => (Number(s.days ?? 0) * 1440 + Number(s.hours ?? 0) * 60 + Number(s.minutes ?? 0)) * 6e4;
  function tryValues(o: string, values: Json) { for (const [k, v] of Object.entries(values)) { const f = fieldsOf(o).find((x) => x.key === k) ?? fail(`unknown_field: ${o} has no field "${k}"`); if (f.read_only) fail(`read_only: ${k} is set by the CRM`); if (!['stage', 'pipeline', 'record', 'user'].includes(f.type)) check(f, v); } }
  function trySteps(o: string, steps: any, deep = 0): number {
    if (!Array.isArray(steps)) fail('bad_steps: steps must be a list'); if (deep > 5) fail('bad_steps: too many branches inside each other'); let n = 0;
    for (const s of steps as Json[]) {
      const on = s.on ?? o, need = (x: any, why: string) => { if (!String(x ?? '').trim()) fail(`bad_steps: ${why}`); }; n++;
      if (['update', 'add_to_segment', 'remove_from_segment'].includes(s.do) && (!TBL[on] || (on === 'task' && o !== 'task'))) fail(`bad_steps: a ${o} has no linked "${on}"`);
      if (s.do === 'task') { need(s.title, 'a task needs a title'); for (const k of ['title', 'description', 'reasoning', 'suggested_script']) fill(s[k], o); tryValues('task', copy({ task_type: s.task_type, priority: s.priority })); if (!(Number(s.due_in_days ?? 0) >= 0 && Number(s.due_in_days ?? 0) <= 3650)) fail('bad_steps: due_in_days must be from 0 to 3650'); }
      else if (s.do === 'note') { need(s.text, 'a note needs text'); fill(s.text, o); }
      else if (s.do === 'update') { if (!Object.keys(s.values ?? {}).length) fail('bad_steps: say what to change'); tryValues(on, s.values); }
      else if (s.do === 'add_to_segment' || s.do === 'remove_from_segment') { const g = segment(s.segment); if (g.object !== on) fail(`bad_steps: the segment "${g.name}" holds another kind of record`); if (g.kind !== 'static') fail(`bad_steps: "${g.name}" fills itself from its rules`); }
      else if (s.do === 'wait') { if (!(waitOf(s) >= 6e4 && waitOf(s) <= 366 * 864e5)) fail('bad_steps: wait from one minute to a year'); }
      else if (s.do === 'if') { if (!Object.keys(s.filter ?? {}).length) fail('bad_steps: a branch needs at least one rule'); tryRules(o, s.filter); n += trySteps(o, s.then ?? [], deep + 1) + trySteps(o, s.else ?? [], deep + 1); }
      else if (s.do === 'hand_off') { need(s.message, 'tell the bot what to do'); fill(s.message, o); if (s.to && !all('bots').some((b) => !b.revoked_at && b.name.toLowerCase() === s.to.toLowerCase())) fail(`not_found: no bot called "${s.to}"`); }
      else fail(`bad_steps: unknown step "${s.do ?? 'none'}"`);
    }
    if (!deep && !(n >= 1 && n <= 50)) fail('bad_steps: a workflow has 1 to 50 steps'); return n;
  }
  function tryWorkflow(w: Json) {
    const t = w.trigger ?? {}; if (!['added', 'changed', 'matches'].includes(t.on)) fail('bad_trigger: "on" must be added, changed or matches');
    if (t.on === 'matches' && !Object.keys(t.filter ?? {}).length) fail('bad_trigger: say what it must match');
    if (t.on === 'changed' && !fieldsOf(w.object).some((f) => f.key === t.field)) fail(`unknown_field: ${w.object} has no field "${t.field ?? ''}"`);
    tryRules(w.object, t.filter); trySteps(w.object, w.steps);
  }
  const hits = (w: Json) => live(TBL[w.object]).filter((r) => passes(w.object, r, w.trigger.filter)).map((r) => r.id);
  function workflowOp(op: Op, ref: (x: any) => any): Json {
    const named = (n: any, not?: string) => { if (!n?.trim()) fail('bad_value: it needs a name'); if (live('workflows').some((x) => x.id !== not && x.name.toLowerCase() === n.trim().toLowerCase())) fail('taken: there is already a workflow with that name'); return n.trim(); };
    if (op.op === 'create_workflow') { const w = { id: uuid(), name: named(op.name), object: op.object ?? 'contact', trigger: op.trigger ?? {}, steps: op.steps ?? [], again: !!op.again, state: 'draft', why: null, active_since: null, created_by: who.name, ...stamp() }; tryWorkflow(w); put('workflows', w); return { workflow: w.id, id: w.id, state: w.state }; }
    const key = String(ref(op.id)).toLowerCase(), w = live('workflows').find((x) => x.id === key || x.name.toLowerCase() === key) ?? fail(`not_found: no workflow "${op.id}"`); let next: Row = w, n = 0;
    if (op.op === 'update_workflow') {
      if (who.kind !== 'owner' && changes.some((c) => c.id !== deciding && ['pending', 'failed'].includes(c.status) && c.ops.some((o: Op) => o.op === 'start_workflow' && [w.id, w.name.toLowerCase()].includes(String(o.id).trim().toLowerCase())))) fail(`locked: the owner is deciding whether to start "${w.name}". Withdraw that change first`);
      if (w.state === 'active' && (op.trigger || op.steps || 'again' in op)) fail(`locked: pause "${w.name}" before you change what it does`);
      next = { ...w, name: op.name ? named(op.name, w.id) : w.name, trigger: op.trigger ?? w.trigger, steps: op.steps ?? w.steps, again: op.again ?? w.again }; tryWorkflow(next);
    } else if (op.op === 'start_workflow') {
      tryWorkflow(w); next = { ...w, state: 'active', why: null, active_since: now() }; const ids = hits(w); inside.set(w.id, new Set(ids)); if (op.existing) n = begin(next, ids, 0, true);
    } else next = op.op === 'pause_workflow' ? { ...w, state: 'paused', why: null } : { ...w, archived_at: now() };
    put('workflows', next); return { workflow: w.id, id: w.id, state: next.state, ...(op.op === 'start_workflow' && { started_for: n }) };
  }
  const halt = (w: Json, why: string) => { Object.assign(db.workflows.get(w.id)!, { state: 'paused', why }); };
  function begin(w: Json, ids: string[], deep: number, existing = false): number {
    const go = [...new Set(ids)].filter((x) => !runs.some((r) => r.workflow_id === w.id && r.record_id === x && (r.state === 'running' || !w.again))); if (!go.length) return 0;
    if (deep >= 5) { halt(w, 'Workflows kept setting each other off.'); return 0; }
    const since = Math.max(+new Date(w.active_since), Date.now() - 36e5), recent = runs.filter((r) => r.workflow_id === w.id && !r.existing && +new Date(r.started_at) >= since).length;
    if (!existing && recent + go.length > 100) { halt(w, `${recent + go.length} records set it off within an hour, and the limit is 100. It did not start for the last ${go.length}.`); return 0; }
    for (const id of go) runs.push({ id: runs.length + 1, workflow_id: w.id, record_id: id, state: 'running', rest: copy(w.steps), due_at: now(), depth: deep, existing, started_at: now(), log: [] });
    return go.length;
  }
  function scan(w: Json, deep: number) { const was = inside.get(w.id) ?? new Set<string>(), ids = hits(w); inside.set(w.id, new Set(ids)); begin(w, ids.filter((x) => !was.has(x)), deep); }
  /** After a change is saved: start what it sets off, then run what can run at once. */
  function setOff(rows: Touched[]) {
    for (const w of live('workflows').filter((x) => x.state === 'active')) try {
      const t = w.trigger, k = t.field; if (t.on === 'matches') { scan(w, depth); continue; }
      const ids = rows.filter((r) => r.tbl === TBL[w.object] && r.after && (t.on === 'added' ? !r.before : !same(flat(r.after)[k], r.before ? flat(r.before)[k] : null))).map((r) => r.id);
      begin(w, ids.filter((id) => { const r = db[TBL[w.object]].get(id); return r && !r.archived_at && passes(w.object, r, t.filter); }), depth);
    } catch (e) { halt(w, `It no longer works: ${(e as Error).message}`); }
    runDue(25);
  }
  function runDue(limit: number): number {
    if (running) return 0; running = true; let n = 0;
    try {
      while (limit-- > 0) {
        const r = runs.filter((x) => x.state === 'running' && x.due_at <= now() && db.workflows.get(x.workflow_id)?.state === 'active' && !db.workflows.get(x.workflow_id)!.archived_at).sort((a, b) => (a.due_at === b.due_at ? a.id - b.id : a.due_at < b.due_at ? -1 : 1))[0];
        if (!r) break; const w = db.workflows.get(r.workflow_id)!, s = r.rest[0], o = w.object as string; if (!s) { r.state = 'done'; limit++; continue; } n++;
        const note = (result: string, change_id: string | null = null) => r.log.push({ at: now(), step: s.do, result, change_id });
        try {
          const id = liveId(o, r.record_id); if (db[TBL[o]].get(id)!.archived_at) { r.state = 'stopped'; note('Stopped: the record is archived'); continue; }
          const to = s.on ?? o, target = linkedId(o, id, to); let rest: Json[] = r.rest.slice(1), due = now(), op: Op | null = null, said = 'Done';
          if (s.do === 'wait') { const d = new Date(Date.now() + waitOf(s)); due = d.toISOString(); said = `Waits until ${d.toLocaleString('en-US', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`; }
          else if (s.do === 'if') { const yes = passes(o, db[TBL[o]].get(id)!, s.filter); rest = [...((yes ? s.then : s.else) ?? []), ...rest]; said = yes ? 'Yes' : 'No'; }
          else if (s.do === 'hand_off') said = `Handed to ${s.to ?? 'the first bot that asks'}`;
          else if (s.do === 'task') { const d = new Date(); d.setDate(d.getDate() + Number(s.due_in_days ?? 0)); d.setHours(17, 0, 0, 0);
            op = { op: 'create', object: 'task', values: copy({ title: fill(s.title, o, id), task_type: s.task_type, priority: s.priority, due_at: d.toISOString(), description: fill(s.description, o, id), reasoning: fill(s.reasoning, o, id), suggested_script: fill(s.suggested_script, o, id), ...Object.fromEntries(ENDS.map((e) => [`${e}_id`, linkedId(o, id, e)])) }) }; }
          else if (s.do === 'note') op = { op: 'log', text: fill(s.text, o, id), on: [{ object: o, id }] };
          else if (!target) said = `Skipped: there is no linked ${to}`;
          else op = s.do === 'update' ? { op: 'update', object: to, id: target, values: s.values } : { op: s.do === 'add_to_segment' ? 'segment_add' : 'segment_remove', id: segment(s.segment).id, records: [target] };
          depth = r.depth + 1; note(said, op && (submit([op], { reason: `A step of the workflow "${w.name}"` }, undefined, `Workflow: ${w.name}`) as Json).review_id); r.rest = rest; r.due_at = due;
        } catch (e) { r.state = 'failed'; note(`Failed: ${(e as Error).message.replace(/^([a-z_]+: )/, '')}`); }
      }
    } finally { running = false; depth = 0; }
    return n;
  }
  function tick() { for (const w of live('workflows').filter((x) => x.state === 'active' && x.trigger.on === 'matches')) try { scan(w, 0); } catch (e) { halt(w, `It no longer works: ${(e as Error).message}`); } return runDue(50); }

  // ------------------------------------------------------------ imports
  const bare = (s: any) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  function guessMap(columns: string[]): (string | null)[] {
    const { person, firm } = HEADS, heads = columns.map(bare), used: string[] = [];
    const firms = heads.some((h) => firm[h]) && !heads.some((h) => /^(e?mail|first|last|given|family|full|surname|contact|jobtitle|birthday)/.test(h));
    return heads.map((h) => {
      const k = /^email\d+(value|address)?$/.test(h) ? 'email' : /^phone\d+(value|number)?$/.test(h) ? 'phone' : h;
      let t: string | null = firms ? (firm[k] ? `company.${firm[k]}` : k === 'name' ? 'company.name' : ['phone', 'address'].includes(person[k]) ? `company.${person[k]}` : null) : person[k] ? `contact.${person[k]}` : firm[k] ? `company.${firm[k]}` : null;
      if (!t && k) for (const o of firms ? ['company', 'contact'] : ['contact', 'company']) { const f = fieldsOf(o).find((x) => !x.read_only && !['user', 'record'].includes(x.type) && [bare(x.label), bare(x.key), o + bare(x.label)].includes(k)); if (f) { t = `${o}.${f.key}`; break; } }
      if (t && used.includes(t)) t = ({ 'contact.email': 'contact.more_emails', 'contact.phone': 'contact.more_phones', 'contact.note': t } as Record<string, string>)[t] ?? null;
      if (t) used.push(t); return t;
    });
  }
  function importOne(o: string, given: Json, keep: string[], update: boolean): { id: string; skipped?: boolean } {
    let v = { ...given }; const unnamed = o === 'company' && !v.name; if (unnamed) v.name = domainOf(v.domain ?? v.website);
    let id = findMatch(o, v); const as = (x: any) => x;
    if (!id && o === 'contact' && !v.email && !v.phone) { const ms = matches(o, v); if (ms.length === 1) id = ms[0].id; }
    if (!id) return { id: save(o, null, v, as) };
    if (!update) return { id, skipped: true };
    if (unnamed) delete v.name;
    const cur = flat(db[TBL[o]].get(id)!), low = (x: any) => String(x).trim().toLowerCase();
    if (o === 'contact') for (const k of ['email', 'phone']) {
      const more = `more_${k}s`, norm = k === 'email' ? low : digits;
      if (v[k] && cur[k]) {
        if (norm(v[k]) === norm(cur[k]) || cur[more].includes(low(v[k]))) delete v[k];
        else if (keep.includes(k)) { v[more] = [...(v[more] ?? []), v[k]]; delete v[k]; } else v[more] = [...(v[more] ?? []), cur[k]];
      }
      if (v[more]) { const xs = [...new Set([...cur[more], ...v[more]].map((x: string) => (k === 'email' ? low(x) : x.trim())))].filter((x) => x !== (v[k] ?? cur[k])); if (xs.length) v[more] = xs; else delete v[more]; }
    }
    v = Object.fromEntries(Object.entries(v).filter(([k]) => /^more_/.test(k) || !(keep.includes(k) && cur[k] != null)));
    if (Object.keys(v).length) save(o, id, v, as);
    return { id };
  }
  function runImport(op: Op): Json {
    const cols = op.columns as string[], rows = op.rows as any[][], update = op.update_existing ?? true, name = op.name?.trim() || `Import of ${today()}`;
    if (!Array.isArray(cols) || !Array.isArray(rows)) fail('bad_import: send columns (headings) and rows (lists of values)');
    if (!rows.length) fail('bad_import: there are no rows'); if (rows.length > 2000) fail('too_many: at most 2000 rows at a time');
    const map: (string | null)[] = !op.map ? guessMap(cols) : Array.isArray(op.map) ? op.map : cols.map((c) => op.map[c] ?? null), used = map.filter(Boolean) as string[];
    for (const t of used) {
      const [o, k] = t.split('.'), f = TBL[o] && fieldsOf(o).find((x) => x.key === k);
      if (!['contact.full_name', 'contact.note'].includes(t) && (!['contact', 'company'].includes(o) || !f || f.read_only || ['user', 'record'].includes(f.type))) fail(`bad_map: "${t}" is not a field to import into`);
      if (used.filter((x) => x === t).length > 1 && !/note$|more_/.test(t)) fail(`bad_map: two columns go to "${t}"`);
    }
    if (!used.length) fail('bad_map: match at least one column to a field');
    const keep = op.keep === true ? used : (op.keep ?? []) as string[], keepOf = (o: string) => [...keep, ...(keep.includes('contact.full_name') ? ['contact.first_name', 'contact.last_name'] : [])].filter((x) => x.startsWith(o)).map((x) => x.split('.')[1]);
    const kc = keepOf('contact'), ko = keepOf('company'), about = used.some((t) => t.startsWith('contact.')) ? 'contact' : 'company', errors: Json[] = [], ids = new Set<string>(), from = log!.length;
    const heading = (t: string) => cols[map.indexOf(t)] ?? cols[map.indexOf('contact.full_name')];
    // drops the cells that do not fit and names them, so the rest of the row still gets in
    const put1 = (o: string, v: Json, k: string[], line: number, enough: (x: Json) => boolean) => {
      const ok = Object.fromEntries(Object.entries(v).filter(([key, x]) => { const f = fieldsOf(o).find((z) => z.key === key)!; try { check(f, x); return true; } catch { errors.push({ row: line, column: heading(`${o}.${key}`), value: String(x).slice(0, 80), problem: f.type === 'enum' ? `is not one of the choices for ${f.label}` : `does not fit ${f.label}` }); return false; } }));
      return enough(ok) ? importOne(o, ok, k, update) : null;
    };
    let done = 0, failed = 0, here = 0; importing = uuid();
    try {
      rows.forEach((r, n) => {
        const c: Json = {}, firm: Json = {}, line = n + 2, notes: string[] = [], mark = log!.length;
        map.forEach((t, i) => {
          const v = String(r[i] ?? '').trim(); if (!t || !v) return;
          const [o, k] = t.split('.'), parts = v.split(/\s*:::\s*/);
          if (k === 'note') notes.push(v);
          else if (k === 'full_name') { const w = v.split(/\s+/); c.first_name ??= w.length > 1 ? w.slice(0, -1).join(' ') : v; if (w.length > 1) c.last_name ??= w.at(-1); }
          else if (/^more_/.test(k)) c[k] = [...(c[k] ?? []), ...parts];
          else if (o === 'contact' && (k === 'email' || k === 'phone')) { c[k] = parts[0]; if (parts.length > 1) c[`more_${k}s`] = [...(c[`more_${k}s`] ?? []), ...parts.slice(1)]; }
          else (o === 'contact' ? c : firm)[k] = v;
        });
        if (!Object.keys(c).length && !Object.keys(firm).length) return;
        done++;
        try {
          const f = firm.name || firm.domain || firm.website ? put1('company', firm, ko, line, (x) => x.name || x.domain || x.website) : null;
          if (Object.keys(c).length && ![c.first_name, c.last_name, c.email, c.phone].some(Boolean)) fail('the contact has no name, email or phone');
          const p = Object.keys(c).length ? put1('contact', c, kc, line, (x) => [x.first_name, x.last_name, x.email, x.phone].some(Boolean) || fail('the contact has no name, email or phone')) : null;
          if (p && f) setLink({ object: 'contact', id: p.id }, { object: 'company', id: f.id }, null);
          const note = notes.join('\n');
          if (p && note && !p.skipped && !all('activity_links').some((l) => l.object_id === p.id && db.activities.get(l.activity_id)!.body === note && !db.activities.get(l.activity_id)!.retracted_at)) activity('note', null, note, {}, [{ object: 'contact', id: p.id }]);
          if (p?.skipped || (!p && f?.skipped)) here++;
          const id = about === 'contact' ? p?.id : f?.id; if (id) ids.add(id);
        } catch (e) {
          takeBack(log!.splice(mark)); failed++;
          const m = (e as Error).message; errors.push({ row: line, problem: m.startsWith('ambiguous') ? 'matches more than one record that is already here' : m.replace(/^[a-z_]+: /, '') });
        }
      });
      const made = new Set<string>(), changed = new Set<string>(), count = (tbl: string) => [...made].filter((x) => x.startsWith(tbl)).length;
      for (const x of log!.slice(from)) if (['contacts', 'companies', 'links'].includes(x.tbl)) (x.before ? changed : made).add(`${x.tbl}|${x.id}`);
      const sid = op.segment?.trim() && addSegment(about, op.segment, 'static', null).id; if (sid) for (const id of ids) join(sid, id);
      const s = { name, rows_processed: done, records_created: count('contacts') + count('companies'), contacts_created: count('contacts'), companies_created: count('companies'), records_updated: [...changed].filter((x) => !made.has(x) && !x.startsWith('links')).length,
        associations_created: count('links'), rows_already_here: here, rows_failed: failed, error_count: errors.length, errors: errors.slice(0, 100) };
      activity('imported', name, null, { created: s.records_created, updated: s.records_updated, failed }, []);
      return copy({ import_id: importing, segment_id: sid || undefined, ...s });
    } finally { importing = ''; }
  }
  const classOf = (op: Op) => (op.op === 'import' || op.op === 'confirm' || op.op === 'consent' ? 'details' : /^(un)?follow$/.test(op.op) ? 'links' : /^(set|remove)_date$/.test(op.op) ? 'details' : ['create', 'update', 'upsert'].includes(op.op) ? (op.object === 'task' ? 'tasks' : 'details') : op.op === 'log' ? 'notes' : op.op === 'complete_task' ? 'tasks' : /^(un)?(link|relate)$/.test(op.op) ? 'links' : op.op === 'merge' ? 'merge' : op.op === 'start_workflow' ? 'automation' : op.op === 'approve_email' ? 'send' : op.op === 'open_booking_page' ? 'public' : op.op === 'mark_sent' ? 'notes' : /^archive|^retract/.test(op.op) ? 'delete' : op.op === 'restore' ? 'details' : 'structure');
  const takeBack = (rows: Touched[]) => { for (const r of [...rows].reverse()) if (r.before) db[r.tbl].set(r.id, r.before); else db[r.tbl].delete(r.id); };
  /** Runs all steps or none, and says which rows they touched. */
  function run(ops: Op[], keep = true): { results: Json[]; rows: Touched[] } {
    const refs: Record<string, string> = {}, ref = (x: any) => (typeof x === 'string' && x.startsWith('$') ? refs[x.slice(1)] ?? fail(`unknown_ref: ${x} was not made earlier in this change`) : x);
    const rows: Touched[] = (log = []); let ok = false;
    try {
      const results = copy(ops).map((op) => { const r = runOp(op, ref); if (op.ref) refs[op.ref] = r.id; return r; });
      for (const r of rows) (r as Json).title = objOf(r.tbl) ? title(objOf(r.tbl)!, r.id) : null;
      ok = keep; return { results, rows };
    } finally {
      log = null;
      if (!ok) takeBack(rows);
    }
  }
  const summary = (c: Json) => ({ review_id: c.id, status: c.status === 'applied' ? 'approved' : c.status, waits_for: c.waits_for, reason: c.note, results: c.results });
  const shown = (rows: Touched[]) => rows.filter((r) => !['activity_links', 'email_people'].includes(r.tbl) && (r.tbl !== 'activities' || AUTHORED.includes(r.after?.kind)));
  function submit(ops: Op[], meta: Json = {}, bot?: Row, flow?: string) {
    who = bot ? { kind: 'bot', name: bot.name } : flow ? { kind: 'system', name: flow } : { kind: 'owner', name: 'You' };
    const waits = new Set<string>(); if (bot) for (const op of ops) { const k = classOf(op); if (settings.approval[k] !== 'auto') waits.add(k); }
    const dry = !!meta.dry_run, r = run(ops, !waits.size && !dry), totals = r.results.filter((x) => x.rows_processed != null).map(({ import_id: _, segment_id: _s, ...x }) => x);
    if (dry) { who = { kind: 'owner', name: 'You' }; return { status: 'preview', results: r.results }; }
    if (bot) { const n = r.rows.filter((x) => !x.before && ['contacts', 'companies', 'deals'].includes(x.tbl)).length; if (n > settings.bulk_limit) { if (!waits.size) takeBack(r.rows); waits.add('big_batch'); } }
    // the simplest of the database's checks on bots, enough to show what happens
    const same3 = bot && changes.filter((c) => c.bot_id === bot.id && c.seq > (bot.guard_from ?? 0) && same(c.ops, ops)).length >= 2, guard = same3 ? 'It sent exactly the same change 3 times within an hour.' : null;
    if (same3) { if (!waits.size) takeBack(r.rows); waits.add('loop'); Object.assign(db.bots.get(bot!.id)!, { paused_at: now(), paused_why: guard }); }
    const c = { id: uuid(), seq: ++seq, by: who.name, by_kind: who.kind, asked_by: meta.asked_by ?? null, reason: meta.reason ?? null, source_ref: meta.source_ref ?? null, status: waits.size ? 'pending' : 'applied', waits_for: [...waits], note: null, edited: false, undoes: null,
      created_at: now(), decided_at: null, ops: copy(ops), bot_id: bot?.id ?? null, guard, seen_at: null, feedback: null, feedback_done_at: null, answers: meta.answers ?? null, touched: r.rows, results: !waits.size ? r.results : totals.length ? totals : null };
    changes.push(c); who = { kind: 'owner', name: 'You' };
    if (c.status === 'applied') setOff(r.rows);
    return summary(c);
  }
  const change = (id: string) => changes.find((c) => c.id === id) ?? fail('not_found: no such change');
  function decide(id: string, approve: boolean, note: string | null, ops: Op[] | null) {
    const c = change(id); if (!['pending', 'failed'].includes(c.status)) fail(`already_decided: this was already ${c.status}`);
    c.decided_at = now(); c.note = note;
    if (!approve) { c.status = 'rejected'; return summary(c); }
    who = { kind: c.by_kind, name: c.by }; deciding = id;
    try { const r = run(ops ?? c.ops); Object.assign(c, { status: 'applied', touched: r.rows, results: r.results, edited: !!ops && !same(ops, c.ops), ops: ops ?? c.ops }); } catch (e) { c.status = 'failed'; c.note = (e as Error).message; }
    deciding = ''; who = { kind: 'owner', name: 'You' }; if (c.status === 'applied') setOff(c.touched); return summary(c);
  }
  function undo(id: string) {
    const c = change(id); if (c.status !== 'applied' || c.undoes) fail('cannot_undo: only a saved change can be undone');
    const VOLATILE = new Set(['updated_at', 'stage_since', 'closed_at', 'completed_at']), rows: Touched[] = (log = []), soft = c.ops[0]?.op === 'import'; let ok = false, left = 0;
    const nameOf = (r: Json) => r.name ?? r.title ?? r.label ?? ([r.first_name, r.last_name].filter(Boolean).join(' ') || 'a record');
    if (soft) importing = id;
    undoing = true;
    try {
      const later = new Set(changes.filter((h) => h.seq > c.seq && h.status === 'applied').flatMap((h) => (h.touched ?? []).filter((x: Touched) => x.before).map((x: Touched) => x.id)));
      for (const r of [...(c.touched as Touched[])].reverse()) {
        const cur = db[r.tbl].get(r.id);
        if (r.tbl === 'activities') { if (cur && AUTHORED.includes(cur.kind)) put('activities', { ...cur, retracted_at: r.before ? r.before.retracted_at : now() }); continue; }
        if (r.tbl === 'activity_links') { if (!(c.touched as Touched[]).some((x) => x.tbl === 'activities' && x.id === r.after?.activity_id)) drop(r.tbl, r.id); continue; }
        if (r.tbl === 'email_people' && !r.before && cur && cur.state !== 'waiting') fail('changed_since: some of these emails were already sent');
        if (['links', 'segment_members'].includes(r.tbl) || (r.tbl === 'email_people' && !r.before)) { quiet = true; if (!r.before) drop(r.tbl, r.id); else put(r.tbl, r.before); quiet = false; continue; }
        if (!cur) continue;
        if (!r.before) {
          if (later.has(r.id) && soft) { left++; continue; }
          if (later.has(r.id)) fail(`changed_since: "${nameOf(cur)}" was edited after this change. Archive it instead`);
          put(r.tbl, { ...cur, archived_at: now() }); continue;
        }
        const next: Json = copy(cur); let moved = false; const back = (to: Json, a: Json, b: Json) => { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
          if (k === 'custom') { back(to.custom, a.custom, b.custom); continue; }
          if (same(a[k], b[k])) continue;
          if (k === 'confirmed_at') { if (same(to[k], a[k])) to[k] = b[k] ?? null; continue; } // a later confirmation stands
          if (!VOLATILE.has(k) && !same(to[k], a[k]) && soft) { moved = true; continue; }
          if (!VOLATILE.has(k) && !same(to[k], a[k])) fail(`changed_since: "${k}" of "${nameOf(cur)}" was changed again after this`);
          if (b[k] === undefined) delete to[k]; else to[k] = b[k];
        } };
        back(next, r.after!, r.before); put(r.tbl, next as Row); if (moved) left++;
      }
      ok = true;
    } finally { log = null; quiet = false; importing = ''; undoing = false; if (!ok) takeBack(rows); }
    c.status = 'undone';
    const u = { id: uuid(), seq: ++seq, by: 'You', by_kind: 'owner', reason: 'Undo', status: 'applied', waits_for: [], note: left ? `${left} edited since the import and left as they are` : null, undoes: id, created_at: now(), ops: [], touched: rows, results: [] };
    changes.push(u); return summary(u);
  }

  // ------------------------------------------------------------ reading
  const spoken = (o: string, id: string) => { const ids = new Set(all('activity_links').filter((l) => l.object === o && l.object_id === id).map((l) => l.activity_id)); return all('activities').filter((a) => ids.has(a.id) && !a.retracted_at && AUTHORED.includes(a.kind)).map((a) => a.at).sort().at(-1) ?? null; };
  const typeOf = (o: string, k: string) => (['created_at', 'updated_at', 'last_activity_at', 'completed_at', 'stage_since', 'closed_at'].includes(k) ? 'datetime' : k === 'created_by' ? 'text' : fieldsOf(o).find((f) => f.key === k)?.type ?? fail(`unknown_field: ${o} has no field "${k}"`));
  const valueOf = (o: string, r: Json, k: string) => (k === 'last_activity_at' ? spoken(o, r.id) : r[k] ?? r.custom?.[k] ?? null);
  const neighbours = (o: string, id: string, other: string) => (o === 'task' ? [db.tasks.get(id)?.[`${other}_id`]].filter(Boolean) : all('links').filter((l) => l[`${o}_id`] === id && l[`${other}_id`]).sort((a, b) => +b.is_primary - +a.is_primary).map((l) => l[`${other}_id`]))
    .map((x: string) => db[TBL[other]].get(x)!).filter((x: Row) => x && !x.archived_at);
  function passes(o: string, r: Row, f?: Json | null): boolean {
    if (!f || !Object.keys(f).length) return true;
    if (f.and) return f.and.every((x: Json) => passes(o, r, x));
    if (f.or) return !f.or.length || f.or.some((x: Json) => passes(o, r, x));
    if (f.not) return !passes(o, r, f.not);
    if (f.linked) return neighbours(o, r.id, f.linked).some((x: Row) => (!f.id || x.id === f.id) && passes(f.linked, x, f.where));
    if (f.segment) { const s = segment(f.segment); return s.kind === 'active' ? passes(o, r, s.filter) : all('segment_members').some((m) => m.segment_id === s.id && m.record_id === r.id); }
    const ty = typeOf(o, f.field), op = f.op ?? 'eq'; let v = valueOf(o, r, f.field), t = f.value === 'me' ? ownerId : f.value;
    const none = v == null || (Array.isArray(v) && !v.length);
    if (op === 'empty') return none; if (op === 'not_empty') return !none;
    const cmp = (a: any, b: any) => (op === 'eq' ? a === b : op === 'neq' ? a !== b : a != null && (op === 'gt' ? a > b : op === 'gte' ? a >= b : op === 'lt' ? a < b : a <= b));
    if (ty === 'date' || ty === 'datetime') {
      if (op === 'past' || op === 'future') return !none && (ty === 'date' ? (op === 'past' ? v < today() : v > today()) : op === 'past' ? new Date(v) < new Date() : new Date(v) > new Date());
      const d = none ? null : ty === 'date' ? v : localDay(new Date(v)), n = Number(t);
      if (op === 'today') return d === today();
      if (op === 'within_last_days') return !!d && d >= today(-n) && d <= today(); if (op === 'within_next_days') return !!d && d >= today() && d <= today(n); if (op === 'older_than_days') return !!d && d < today(-n);
      return ty === 'datetime' && /\d:\d/.test(String(t)) ? cmp(none ? null : +new Date(v), +new Date(t)) : cmp(d, String(t).slice(0, 10));
    }
    if (op === 'in') return (t as any[]).some((x) => String(x).toLowerCase() === String(v).toLowerCase());
    if (ty === 'number' || ty === 'currency') return cmp(none ? null : Number(v), Number(String(t).replace(/[$,\s]/g, '')));
    if (ty === 'boolean') return (op === 'neq') !== (!!v === (String(t) === 'true'));
    const a = none ? null : (Array.isArray(v) ? v.join(' ') : String(v)).toLowerCase(), b = String(t).toLowerCase();
    return op === 'contains' ? !!a?.includes(b) : op === 'not_contains' ? !a?.includes(b) : op === 'starts' ? !!a?.startsWith(b) : op === 'neq' ? a !== b : a === b;
  }
  const HAY: Record<string, string[]> = { contact: ['first_name', 'last_name', 'email', 'more_emails', 'phone', 'job_title', 'address'], company: ['name', 'domain', 'phone', 'industry', 'address'], deal: ['name', 'deal_type'], task: ['title', 'description', 'reasoning'] };
  const found = (o: string, r: Row, q?: string) => {
    if (!q?.trim()) return true;
    if (digits(q).length >= 4 && !/[a-z]/i.test(q) && (o === 'contact' || o === 'company')) return [r.phone, ...(r.more_phones ?? [])].some((p) => digits(p).includes(digits(q)));
    const hay = HAY[o].map((k) => r[k]).flat().filter(Boolean).join(' ').toLowerCase(); return q.toLowerCase().trim().split(/\s+/).every((w) => hay.includes(w));
  };
  const first = (o: string, id: string, other: string) => { const x = neighbours(o, id, other)[0]; return x ? brief(other, x.id) : null; };
  const extras = (o: string, r: Json): Json => (o === 'contact' ? { company: first(o, r.id, 'company') }
    : o === 'company' ? { contacts: neighbours(o, r.id, 'contact').length, deals: neighbours(o, r.id, 'deal').filter((d: Row) => d.status === 'open').length }
    : o === 'deal' ? { stage: db.stages.get(r.stage_id)?.name, pipeline: db.pipelines.get(r.pipeline_id)?.name, company: first(o, r.id, 'company'), contact: first(o, r.id, 'contact') }
    : { ...Object.fromEntries(ENDS.map((e) => [e, brief(e, r[`${e}_id`])])), phone: db.contacts.get(r.contact_id)?.phone ?? db.companies.get(r.company_id)?.phone ?? null });
  const out = (o: string, r: Row): Json => ({ ...flat(r), title_: title(o, r.id), links_: extras(o, r), ...(o !== 'task' && { last_activity_at: spoken(o, r.id) }) });
  function list(p: Json) {
    const o = p.object as string, order: Json[] = p.sort?.length ? p.sort : o === 'contact' ? [{ field: 'first_name' }, { field: 'last_name' }] : o === 'company' ? [{ field: 'name' }] : o === 'task' ? [{ field: 'due_at' }] : [{ field: 'created_at', dir: 'desc' }];
    const key = (r: Row, k: string) => { const v = valueOf(o, r, k); return typeof v === 'string' ? v.toLowerCase() : v; };
    const rows = live(TBL[o]).filter((r) => passes(o, r, p.filter) && found(o, r, p.q)).sort((a, b) => { for (const s of order) { const x = key(a, s.field), y = key(b, s.field); if (x === y) continue; if (x == null) return 1; if (y == null) return -1; return (x < y ? -1 : 1) * (s.dir === 'desc' ? -1 : 1); } return 0; });
    const off = p.offset ?? 0; return { total: rows.length, offset: off, rows: rows.slice(off, off + (p.limit ?? 50)).map((r) => out(o, r)) };
  }
  const entry = (a: Row) => ({ id: a.id, seq: a.seq, kind: a.kind, at: a.at, title: a.title, body: a.body, data: a.data, by: a.actor, by_kind: a.actor_kind, on: all('activity_links').filter((l) => l.activity_id === a.id).map((l) => brief(l.object, l.object_id)) });
  function timeline(p: Json) {
    const ids = p.object && new Set(all('activity_links').filter((l) => l.object === p.object && l.object_id === liveId(p.object, p.id)).map((l) => l.activity_id)), lim = p.limit ?? 50;
    const items = all('activities').filter((a) => !a.retracted_at && (ids ? ids.has(a.id) : !a.data?.import || a.kind === 'imported') && (!p.kinds || p.kinds.includes(a.kind)) && (!p.before || a.at < p.before || (a.at === p.before && a.seq < (p.before_seq ?? 0)))).sort((a, b) => (a.at === b.at ? b.seq - a.seq : a.at < b.at ? 1 : -1)).slice(0, lim).map(entry);
    return { items, more: items.length === lim };
  }
  const reads: Record<string, (p: Json) => any> = {
    schema: () => ({ fields: Object.fromEntries(Object.keys(TBL).map((o) => [o, fieldsOf(o)])), pipelines: live('pipelines').sort((a, b) => a.position - b.position).map((p) => ({ id: p.id, name: p.name, sales: p.sales, item: p.item, stages: live('stages').filter((s) => s.pipeline_id === p.id).sort((a, b) => a.position - b.position) })), segments: live('segments').sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1)).map(({ id, name, object, kind }) => ({ id, name, object, kind })), owners: [{ id: ownerId, name: 'You' }], ...settings }),
    list, timeline,
    segments: (p) => live('segments').filter((s) => (!p.id || s.id === p.id) && (!p.object || s.object === p.object)).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1)).map((s) => ({ ...s, member_count: members(s).length })),
    segment_preview: (p) => { tryRules(p.object, p.filter); return list({ object: p.object, filter: p.filter, limit: 10 }); },
    import_map: (p) => guessMap(p.columns),
    workflows: (p) => live('workflows').filter((w) => !p.id || w.id === p.id).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1)).map((w) => {
      const mine = runs.filter((r) => r.workflow_id === w.id), n = (s: string) => mine.filter((r) => r.state === s).length;
      return { ...w, counts: { running: n('running'), done: n('done'), failed: n('failed') }, runs: p.id ? mine.slice(-50).reverse().map((r) => ({ id: r.id, record: brief(w.object, r.record_id), state: r.state, started_at: r.started_at, due_at: r.state === 'running' ? r.due_at : null, log: r.log })) : null };
    }),
    booking_pages: (p) => live('booking_pages').filter((b) => !p.id || b.id === p.id).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1)).map(({ archived_at: _, ...b }) => ({ ...b, booked: changes.filter((c) => c.by === `Booking page: ${b.name}` && c.status === 'applied').length })),
    free_times: (p) => freeTimes(findPage(p.id), p.from, Math.min(p.days ?? 14, 31)),
    templates: (p) => live('templates').filter((t) => !p.id || t.id === p.id).sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1)),
    emails: (p) => live('emails').filter((e) => !p.id || e.id === p.id).reverse().map(({ people, segments, ...e }) => {
      const q = all('email_people').filter((x) => x.email_id === e.id), n = (s: string) => q.filter((x) => x.state === s).length;
      return { ...e, to: people.map((x: string) => ({ id: x, title: title('contact', x) })), segments: segments.map((x: string) => ({ id: x, name: db.segments.get(x)?.name })), counts: { waiting: n('waiting'), sent: n('sent'), skipped: n('skipped') },
        people: p.id ? q.map((x): Json => ({ ...x, title: title('contact', x.contact_id) })).sort((a, b) => +(a.state !== 'waiting') - +(b.state !== 'waiting') || ((a.at ?? '') > (b.at ?? '') ? -1 : 1)).slice(0, 100) : null };
    }),
    email_preview: (p) => {
      const e = p.id ? live('emails').find((x) => x.id === p.id) ?? fail('not_found: no such email') : null, subj = p.subject ?? e?.subject ?? '', body = p.body ?? e?.body ?? ''; tryEmail(subj, body);
      const w = emailWho(p.to?.map((x: string) => liveId('contact', x)) ?? e?.people ?? [], p.segments?.map((x: string) => segment(x).id) ?? e?.segments ?? []), ok = w.filter((x) => !x.why), out_ = w.filter((x) => x.why), off = p.offset ?? 0;
      return { total: ok.length, left_out: out_.slice(0, 50).map(({ address: _, ...x }) => x), left_out_total: out_.length, people: ok.slice(off, off + (p.limit ?? 5)).map(({ why: _, ...x }) => ({ ...x, subject: fill(subj, 'contact', x.contact_id), body: fill(body, 'contact', x.contact_id) })) };
    },
    workflow_estimate: (p) => { tryRules(p.object, p.trigger?.filter); return list({ object: p.object, filter: p.trigger?.filter, limit: 10 }); },
    imports: () => changes.filter((c) => c.ops[0]?.op === 'import' && ['applied', 'undone'].includes(c.status)).reverse().map((c) => ({ id: c.results[0].import_id, name: c.results[0].name, created_at: c.created_at, by: c.by, by_kind: c.by_kind, change_id: c.id, status: c.status, summary: c.results[0] })),
    record: (p) => {
      const o = p.object, id = liveId(o, p.id), r = db[TBL[o]].get(id)!;
      const links = o === 'task' ? [] : ENDS.filter((e) => e !== o).flatMap((e) => neighbours(o, id, e).map((x: Row) => ({ object: e, id: x.id, title: title(e, x.id), primary: all('links').some((l) => l.is_primary && l[`${o}_id`] === id && l[`${e}_id`] === x.id), info: { ...x, stage: db.stages.get(x.stage_id)?.name } })));
      return { object: o, record: out(o, r), moved: id !== p.id, links, ...(o === 'task' ? { told: whoHears(r), matched: matched(r.transcript, r.watch_words) } : { followers: followersOf(o, id) }), ...(o === 'contact' && { relations: relationsOf(id), dates: live('dates').filter((d) => d.contact_id === id).sort((a, b) => (a.on_date < b.on_date ? -1 : 1)).map((d) => ({ what: d.what, on: d.on_date, yearly: d.yearly })) }), segments: live('segments').filter((s) => s.object === o && passes(o, r, { segment: s.id })).map(({ id: sid, name, kind }) => ({ id: sid, name, kind })), open_tasks: o === 'task' ? null : list({ object: 'task', filter: { and: [{ field: `${o}_id`, value: id }, { field: 'status', op: 'neq', value: 'completed' }] } }).rows };
    },
    search: (p) => (p.q?.trim() ? Object.keys(TBL).flatMap((o) => list({ object: o, q: p.q, limit: 6 }).rows.map((x) => ({ object: o, id: x.id, title: x.title_, detail: o === 'contact' ? x.email ?? x.phone : o === 'company' ? x.domain : o === 'deal' ? x.links_.stage : x.status }))) : []),
    board: (p) => {
      const pid = p.pipeline_id ?? live('pipelines').sort((a, b) => a.position - b.position)[0].id;
      return { pipeline_id: pid, stages: live('stages').filter((s) => s.pipeline_id === pid).sort((a, b) => a.position - b.position).map((s) => {
        const ds = live('deals').filter((d) => d.stage_id === s.id && passes('deal', d, p.filter) && found('deal', d, p.q)).sort((a, b) => (a.stage_since < b.stage_since ? 1 : -1)), totals: Json = {};
        for (const d of ds) if (d.amount != null) totals[d.currency] = (totals[d.currency] ?? 0) + d.amount;
        return { id: s.id, name: s.name, kind: s.kind, count: ds.length, totals, deals: ds.slice(0, 100).map((d) => out('deal', d)) };
      }) };
    },
    dashboard: () => {
      const openDeals = live('deals').filter((d) => d.status === 'open'), sold = (d: Json) => db.pipelines.get(d.pipeline_id)!.sales as boolean, since = (n: number) => new Date(Date.now() - n * 864e5).toISOString(), closed = live('deals').filter((d) => sold(d) && d.status !== 'open' && d.closed_at >= since(90)), won = closed.filter((d) => d.status === 'won');
      const due = live('tasks').filter((t) => t.due_at && t.due_at >= since(30) && t.due_at <= now()), done = due.filter((t) => t.status === 'completed'), rate = (a: number, b: number) => (b ? a / b : null);
      const groups = new Map<string, Json>(), others = new Map<string, Json>(), inOrder = (m: Map<string, Json>) => [...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, g]) => g);
      for (const d of openDeals.filter((x) => !sold(x))) { const s = db.stages.get(d.stage_id)!, p = db.pipelines.get(d.pipeline_id)!, k = `${pad(p.position)}|${pad(s.position)}`, g = others.get(k) ?? { pipeline: p.name, stage: s.name, deals: 0 }; g.deals++; others.set(k, g); }
      for (const d of openDeals.filter(sold)) { const s = db.stages.get(d.stage_id)!, p = db.pipelines.get(d.pipeline_id)!, k = `${p.position}|${pad(s.position)}|${d.currency}`, g = groups.get(k) ?? { pipeline: p.name, stage: s.name, currency: d.currency, deals: 0, value: 0 }; g.deals++; g.value += d.amount ?? 0; groups.set(k, g); }
      return { date: today(), check_total: toCheck().length, touch: touch(), tasks: list({ object: 'task', limit: 20, filter: { and: [{ field: 'due_at', op: 'lte', value: today() }, { or: [{ field: 'status', value: 'pending' }, { and: [{ field: 'status', value: 'snoozed' }, { field: 'snoozed_until', op: 'past' }] }] }] } }),
        overdue: live('tasks').filter((t) => t.status === 'pending' && t.due_at && localDay(new Date(t.due_at)) < today()).length, pipeline: inOrder(groups), other_pipelines: inOrder(others),
        attention: openDeals.filter((d) => d.close_date && d.close_date < today()).map((d) => ({ id: d.id, title: d.name, close_date: d.close_date, why: 'past_close_date' })), recent: timeline({ limit: 15 }).items,
        reports: { conversion: { won: won.length, lost: closed.length - won.length, rate: rate(won.length, closed.length) }, velocity: { average_days: won.length ? Math.round((won.reduce((n, d) => n + (+new Date(d.closed_at) - +new Date(d.created_at)) / 864e5, 0) / won.length) * 10) / 10 : null }, task_completion: { due: due.length, completed: done.length, rate: rate(done.length, due.length) } },
        waiting: changes.filter((c) => c.status === 'pending').length };
    },
    check: (p) => { const rows = toCheck().filter((r) => !p.object || r.object === p.object), off = p.offset ?? 0; return { days: settings.check_days, total: rows.length, offset: off, rows: rows.slice(off, off + Math.min(p.limit ?? 50, 200)) }; },
    duplicates: () => ['contact', 'company'].flatMap((o) => live(TBL[o]).flatMap((a, i, xs) => xs.slice(i + 1).flatMap((b) => {
      const why = matches(o, a).filter((m) => m.id === b.id).map((m) => `same ${m.same}`); return why.length ? [{ object: o, a: brief(o, a.id), b: brief(o, b.id), why: why.join(', ') }] : [];
    }))),
    changes: (p) => changes.filter((c) => (!p.status || c.status === p.status || (p.status === 'open' && ['pending', 'failed'].includes(c.status))) && (!p.by_kind || c.by_kind === p.by_kind)).reverse().slice(0, p.limit ?? 30).map(({ touched: _, ops: _o, results: _r, ...c }) => c),
    change: (p) => { const { touched, ...c } = change(p.id), i = c.ops[0]?.op === 'import'; return { ...c, ...(i && { import: { name: c.ops[0].name, ...c.results?.[0] }, ops: [{ ...c.ops[0], rows: undefined }] }), rows: shown(touched).slice(0, i ? 200 : undefined) }; },
    news: (p) => {
      const n = changes.filter((c) => c.by_kind === 'bot' && c.status === 'applied' && !c.decided_at && !c.seen_at).reverse();
      const told = (c: Json) => [...new Map((c.touched as Touched[]).filter((r) => objOf(r.tbl) || (r.tbl === 'activities' && !r.before && AUTHORED.includes(r.after?.kind))).map((r) => {
        const on = all('activity_links').find((l) => l.activity_id === r.id), o = objOf(r.tbl) ?? on?.object, id = objOf(r.tbl) ? r.id : on?.object_id;
        return [r.id, { object: o, id, title: title(o, id), did: r.tbl === 'activities' ? r.after!.kind : r.before ? 'changed' : 'added', text: r.after?.body ?? undefined }];
      })).values()];
      return { total: n.length, items: n.slice(0, p.limit ?? 20).map(({ touched: t, ops: o, results, ...c }) => ({ ...c, ...(o[0]?.op === 'import' && { import: results[0] }), titles: (t as Touched[]).map((x) => x.after?.label ?? x.after?.name ?? (x.tbl === 'emails' && x.after?.subject)).filter((x) => x && !told({ touched: t }).length), count: told({ touched: t }).length, told: told({ touched: t }).slice(0, 6) })),
        stopped: live('bots').filter((b) => b.paused_at && !b.revoked_at).map((b) => ({ id: b.id, name: b.name, why: b.paused_why, at: b.paused_at, change: changes.findLast((c) => c.bot_id === b.id && c.status === 'pending' && c.guard)?.id })), workflows: live('workflows').filter((w) => w.why).map(({ id, name, why }) => ({ id, name, why })) };
    },
    bots: () => all('bots').map(({ key: _, ...b }) => b),
    views: () => all('views').sort((a, b) => (a.name < b.name ? -1 : 1)),
    settings: () => settings,
  };
  const manages: Record<string, (p: Json) => any> = {
    save_view: (p) => { live(TBL[p.object]).forEach((r) => passes(p.object, r, p.definition?.filter)); const old = all('views').find((v) => v.object === p.object && v.name === p.name), v = { id: old?.id ?? uuid(), object: p.object, name: p.name, definition: p.definition, pinned: !!p.pinned }; db.views.set(v.id, v); return { id: v.id }; },
    delete_view: (p) => { db.views.delete(p.id); return { ok: true }; },
    add_bot: (p) => { if (all('bots').some((b) => b.name.toLowerCase() === p.name.toLowerCase())) fail('taken: there is already a bot with that name'); const b = { id: uuid(), name: p.name, key: `crm_${uuid()}${uuid()}`.replaceAll('-', ''), can_write: p.can_write ?? true, created_at: now(), last_used_at: null as string | null, revoked_at: null, lookups_today: 0 }; db.bots.set(b.id, b); return { id: b.id, key: b.key }; },
    seen: (p) => { for (const c of changes) if (c.by_kind === 'bot' && c.status === 'applied' && !c.seen_at && (c.id === p.id || c.seq <= p.up_to)) c.seen_at = now(); return { ok: true }; },
    send_back: (p) => { if (!p.text?.trim()) fail('bad_value: say what should change'); const c = change(p.id); if (!c.bot_id) fail('not_found: that change did not come from a bot'); Object.assign(c, { feedback: p.text.trim(), feedback_done_at: null, seen_at: now() }); return { ok: true }; },
    resume_bot: (p) => { Object.assign(get('bots', p.id), { paused_at: null, paused_why: null, guard_from: seq }); return { ok: true }; },
    revoke_bot: (p) => { get('bots', p.id).revoked_at = now(); return { ok: true }; },
    set: (p) => {
      if (p.key === 'timezone') try { new Intl.DateTimeFormat('en', { timeZone: p.value }); } catch { fail('bad_value: unknown time zone'); }
      if (p.key === 'currency' && !/^[A-Z]{3}$/.test(p.value)) fail('bad_value: use a three-letter currency');
      if (p.key === 'bulk_limit' && !(Number.isInteger(p.value) && p.value >= 0 && p.value <= 1000)) fail('bad_value: use a whole number from 0 to 1000');
      if (p.key === 'names' && Object.entries(p.value as Json).some(([k, v]) => !TBL[k] || ![v.one, v.many].every((x) => x?.trim() && x.length <= 30))) fail('bad_value: give each kind a name for one and for many, up to 30 letters');
      if (p.key === 'check_days' && !(Number.isInteger(p.value) && p.value >= 1 && p.value <= 3650)) fail('bad_value: use a whole number of days from 1 to 3650');
      if (p.key === 'call_numbers' && !(Array.isArray(p.value) && p.value.length <= 10 && p.value.every((n: Json) => n?.name?.trim() && n.name.length <= 40 && /^[+0-9 ().-]{3,30}$/.test(n.number ?? '')))) fail('bad_value: give up to 10 numbers, each with a short name and a phone number');
      settings[p.key] = p.value; return { [p.key]: p.value };
    },
  };

  for (const f of builtIn()) db.fields.set(f.id, f);
  [...db.fields.values()].find((f) => f.key === 'recording_consent')!.options.push({ value: 'withdrawn', label: 'Withdrawn' });
  run([{ op: 'create_pipeline', name: 'Sales', stages: ['New', 'Contacted', 'Meeting booked', 'Proposal sent', 'Won', 'Lost'] }]);

  return {
    /** The owner's calls. Answers are copies, as they would be over the network. */
    call(fn: string, a: Json): any {
      const pick = (m: Record<string, (p: Json) => any>) => (m[a.action] ?? fail(`unknown_action: ${a.action}`))(copy(a.args ?? {}));
      return copy(fn === 'read' ? pick(reads) : fn === 'manage' ? pick(manages) : fn === 'write' ? submit(a.ops, a.meta ?? {}) : fn === 'tick' ? tick() : fn === 'book' ? book(a.slug, a.action, a.args ?? {}) : fn === 'decide' ? decide(a.id, a.approve, a.note, a.ops) : undo(a.id));
    },
    /** A change sent with a bot's key. */
    bot(key: string, ops: Op[], meta: Json) {
      const b = all('bots').find((x) => x.key === key && !x.revoked_at) ?? fail('bad_key'); if (b.paused_at) fail(`paused: ${b.paused_why}`); b.last_used_at = now(); b.lookups_today++; return submit(ops, meta, b);
    },
  };
}
