// A small stand-in for the database, for the demo only, in plain JavaScript: some phone apps cannot run
// WebAssembly, so the real engine cannot run inside the page there. It answers the same calls with the same
// shapes. The rules that count are the ones in supabase/migrations, which have their own tests.
import type { Json, Obj, Op } from '../api';
import tablesSql from '../../../supabase/migrations/20261226220000_tables.sql?raw';

type Row = Json & { id: string };
type Touched = { tbl: string; id: string; before: Row | null; after: Row | null };
const TBL: Record<string, string> = { contact: 'contacts', company: 'companies', deal: 'deals', task: 'tasks' };
const ENDS = ['contact', 'company', 'deal'] as const;
const AUTHORED = ['note', 'call', 'email', 'meeting'];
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

/** The built-in fields, read from the migration so that there is one list. */
const builtIn = () => [...tablesSql.matchAll(/^\s*\('(contact|company|deal|task)','(\w+)','((?:[^']|'')*)','(\w+)',(\d+),'(\[.*?\])',(true|false),(true|false)\)/gm)]
  .map(([, object, key, label, type, position, options, , ro]) => ({ id: uuid(), object, key, label: label.replaceAll("''", "'"), type, position: +position, options: JSON.parse(options), standard: true, read_only: ro === 'true', archived_at: null }));

export function createEngine(ownerId: string) {
  const db: Record<string, Map<string, Row>> = Object.fromEntries(['contacts', 'companies', 'deals', 'tasks', 'links', 'fields', 'pipelines', 'stages', 'activities', 'activity_links', 'views', 'bots'].map((t) => [t, new Map()]));
  const settings: Json = { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago', currency: 'USD', bulk_limit: 10, approval: { details: 'auto', notes: 'auto', tasks: 'auto', links: 'auto', structure: 'auto' } };
  const changes: Json[] = [];
  let log: Touched[] | null = null, who = { kind: 'owner', name: 'You' }, seq = 0, quiet = false;
  const all = (t: string) => [...db[t].values()], live = (t: string) => all(t).filter((r) => !r.archived_at);
  const now = () => new Date().toISOString();

  // ------------------------------------------------------------ writing rows, with a trail for undo
  const put = (tbl: string, row: Row) => {
    const before = db[tbl].get(row.id) ?? null;
    if (before && same(before, row)) return row;
    const after = { ...row, ...(before && 'updated_at' in before && { updated_at: now() }) };
    db[tbl].set(row.id, after); log?.push({ tbl, id: row.id, before: copy(before), after: copy(after) });
    if (!quiet) tell(tbl, before, after);
    return after;
  };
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
    const a = put('activities', { id: uuid(), seq: ++seq, kind, at: at ? new Date(at).toISOString() : now(), title: name, body, data, actor: who.name, actor_kind: who.kind, retracted_at: null });
    for (const o of on) if (o.id) put('activity_links', { id: uuid(), activity_id: a.id, object: o.object, object_id: o.id });
    return a.id;
  };
  const linked = (kind: string, l: Json) => { const ends = ENDS.filter((o) => l[`${o}_id`]).map((o) => brief(o, l[`${o}_id`])!); activity(kind, null, null, { ends }, ends); };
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
    const x = flat(b), y = flat(a), ch = fieldsOf(o).filter((f) => !['stage_id', 'status', 'snoozed_until'].includes(f.key) && !same(x[f.key], y[f.key])).map((f) => ({ field: f.key, label: f.label, from: x[f.key] ?? null, to: y[f.key] ?? null }));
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
    const row: Row = cur ? { ...cur, ...std, custom: { ...cur.custom, ...custom } } : { id: uuid(), ...blank, ...(o === 'task' && { task_type: 'todo', priority: 'normal', status: 'pending', assigned_to: ownerId, ...(who.kind === 'bot' && { source_agent: who.name }) }), ...(o === 'deal' && { currency: settings.currency }),
      ...Object.fromEntries(Object.entries(std).filter(([, v]) => v != null)), custom, created_by: who.name, created_at: now(), updated_at: now(), archived_at: null, merged_into: null };
    for (const [k, v] of Object.entries(row.custom)) if (v == null) delete row.custom[k];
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
    quiet = was; activity('merged', title(o, keep), null, { object: o, from: name, from_id: lose }, [{ object: o, id: keep }]);
  }

  // ------------------------------------------------------------ operations
  const options = (list: any) => { if (!Array.isArray(list) || !list.length) fail('bad_options: a dropdown needs a list of options'); return list.map((x: any) => (typeof x === 'object' ? { value: x.value, label: x.label ?? x.value } : { value: slug(x), label: x.trim() })); };
  const get = (t: string, id: any) => db[t].get(id) ?? fail('not_found: there is no such item');
  const stageKind = (n: string) => (/^(closed )?won$/i.test(n) ? 'won' : /^(closed )?lost$/i.test(n) ? 'lost' : 'open');
  const stamp = () => ({ created_at: now(), archived_at: null });
  function runOp(op: Op, ref: (x: any) => any): Json {
    const o = op.object as string, made = (id: string, created: boolean, dup: Json[] = []) => ({ object: o, id, created, ...(dup.length && { possible_duplicates: dup.map(({ r: _, ...m }) => m) }) });
    switch (op.op) {
      case 'create': { const dup = matches(o, op.values); return made(save(o, null, op.values, ref), true, dup); }
      case 'update': return made(save(o, liveId(o, ref(op.id)), op.values, ref, op.keep_existing), false);
      case 'upsert': { const id = findMatch(o, op.values), dup = id ? [] : matches(o, op.values); return made(save(o, id, op.values, ref, op.keep_existing), !id, dup); }
      case 'archive': { const id = liveId(o, ref(op.id)); put(TBL[o], { ...get(TBL[o], id), archived_at: now() }); return { object: o, id }; }
      case 'restore': { const id = liveId(o, op.id); put(TBL[o], { ...get(TBL[o], id), archived_at: null }); return { object: o, id }; }
      case 'merge': merge(o, liveId(o, op.keep), liveId(o, op.lose)); return { object: o, id: op.keep };
      case 'link': setLink({ object: op.a.object, id: liveId(op.a.object, ref(op.a.id)) }, { object: op.b.object, id: liveId(op.b.object, ref(op.b.id)) }, op.primary ?? null); return {};
      case 'unlink': { const l = all('links').find((x) => x[`${op.a.object}_id`] === op.a.id && x[`${op.b.object}_id`] === op.b.id) ?? fail('not_found: those records are not linked'); drop('links', l.id); return {}; }
      case 'log': if (!op.text?.trim() && !(op.kind !== 'note' && op.outcome)) fail(`bad_value: a ${op.kind ?? 'note'} needs text`);
        return { activity: activity(op.kind ?? 'note', op.title ?? null, op.text ?? null, copy({ outcome: op.outcome, minutes: op.minutes, source_url: op.source_url }), op.on.map((x: Json) => ({ object: x.object, id: liveId(x.object, ref(x.id)) })), op.at) };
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
        const p = put('pipelines', { id: uuid(), name: op.name, position: db.pipelines.size + 1, ...stamp() }), names: string[] = [...(op.stages ?? ['New', 'In progress'])];
        for (const [k, n] of [['won', 'Won'], ['lost', 'Lost']]) if (!names.some((x) => stageKind(x) === k)) names.push(n);
        names.forEach((name, i) => put('stages', { id: uuid(), pipeline_id: p.id, name, kind: stageKind(name), position: i + 1, ...stamp() })); return { id: p.id };
      }
      case 'update_pipeline': { put('pipelines', { ...get('pipelines', op.id), ...(op.name && { name: op.name }) }); (op.stage_order as string[] | undefined)?.forEach((id, i) => put('stages', { ...get('stages', id), position: i + 1 })); return { id: op.id }; }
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
      default: return fail(`unknown_op: ${op.op}`);
    }
  }
  const classOf = (op: Op) => (['create', 'update', 'upsert'].includes(op.op) ? (op.object === 'task' ? 'tasks' : 'details') : op.op === 'log' ? 'notes' : op.op === 'complete_task' ? 'tasks' : /^(un)?link$/.test(op.op) ? 'links' : op.op === 'merge' ? 'merge' : /^archive|^retract/.test(op.op) ? 'delete' : op.op === 'restore' ? 'details' : 'structure');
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
      if (!ok) for (const r of [...rows].reverse()) if (r.before) db[r.tbl].set(r.id, r.before); else db[r.tbl].delete(r.id);
    }
  }
  const summary = (c: Json) => ({ review_id: c.id, status: c.status === 'applied' ? 'approved' : c.status, waits_for: c.waits_for, reason: c.note, results: c.results });
  const shown = (rows: Touched[]) => rows.filter((r) => r.tbl !== 'activity_links' && (r.tbl !== 'activities' || AUTHORED.includes(r.after?.kind)));
  function submit(ops: Op[], meta: Json = {}, bot?: Row) {
    who = bot ? { kind: 'bot', name: bot.name } : { kind: 'owner', name: 'You' };
    const waits = new Set<string>(); if (bot) for (const op of ops) { const k = classOf(op); if (settings.approval[k] !== 'auto') waits.add(k); }
    let r = run(ops, !waits.size);
    if (bot) { const n = r.rows.filter((x) => !x.before && ['contacts', 'companies', 'deals'].includes(x.tbl)).length; if (n > settings.bulk_limit) { if (!waits.size) for (const x of [...r.rows].reverse()) if (x.before) db[x.tbl].set(x.id, x.before); else db[x.tbl].delete(x.id); waits.add('big_batch'); } }
    const c = { id: uuid(), seq: ++seq, by: who.name, by_kind: who.kind, asked_by: meta.asked_by ?? null, reason: meta.reason ?? null, source_ref: meta.source_ref ?? null, status: waits.size ? 'pending' : 'applied', waits_for: [...waits], note: null, edited: false, undoes: null,
      created_at: now(), decided_at: null, ops: copy(ops), touched: r.rows, results: waits.size ? null : r.results };
    changes.push(c); who = { kind: 'owner', name: 'You' };
    return summary(c);
  }
  const change = (id: string) => changes.find((c) => c.id === id) ?? fail('not_found: no such change');
  function decide(id: string, approve: boolean, note: string | null, ops: Op[] | null) {
    const c = change(id); if (!['pending', 'failed'].includes(c.status)) fail(`already_decided: this was already ${c.status}`);
    c.decided_at = now(); c.note = note;
    if (!approve) { c.status = 'rejected'; return summary(c); }
    who = { kind: c.by_kind, name: c.by };
    try { const r = run(ops ?? c.ops); Object.assign(c, { status: 'applied', touched: r.rows, results: r.results, edited: !!ops && !same(ops, c.ops), ops: ops ?? c.ops }); } catch (e) { c.status = 'failed'; c.note = (e as Error).message; }
    who = { kind: 'owner', name: 'You' }; return summary(c);
  }
  function undo(id: string) {
    const c = change(id); if (c.status !== 'applied' || c.undoes) fail('cannot_undo: only a saved change can be undone');
    const VOLATILE = new Set(['updated_at', 'stage_since', 'closed_at', 'completed_at']), rows: Touched[] = (log = []); let ok = false;
    const nameOf = (r: Json) => r.name ?? r.title ?? r.label ?? ([r.first_name, r.last_name].filter(Boolean).join(' ') || 'a record');
    try {
      for (const r of [...(c.touched as Touched[])].reverse()) {
        const cur = db[r.tbl].get(r.id);
        if (r.tbl === 'activities') { if (cur && AUTHORED.includes(cur.kind)) put('activities', { ...cur, retracted_at: r.before ? r.before.retracted_at : now() }); continue; }
        if (r.tbl === 'activity_links') { if (!(c.touched as Touched[]).some((x) => x.tbl === 'activities' && x.id === r.after?.activity_id)) drop(r.tbl, r.id); continue; }
        if (r.tbl === 'links') { quiet = true; if (!r.before) drop('links', r.id); else put('links', r.before); quiet = false; continue; }
        if (!cur) continue;
        if (!r.before) {
          if (changes.some((h) => h.seq > c.seq && h.status === 'applied' && h.touched?.some((x: Touched) => x.id === r.id && x.before))) fail(`changed_since: "${nameOf(cur)}" was edited after this change. Archive it instead`);
          put(r.tbl, { ...cur, archived_at: now() }); continue;
        }
        const next: Json = copy(cur), back = (to: Json, a: Json, b: Json) => { for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
          if (k === 'custom') { back(to.custom, a.custom, b.custom); continue; }
          if (same(a[k], b[k])) continue;
          if (!VOLATILE.has(k) && !same(to[k], a[k])) fail(`changed_since: "${k}" of "${nameOf(cur)}" was changed again after this`);
          if (b[k] === undefined) delete to[k]; else to[k] = b[k];
        } };
        back(next, r.after!, r.before); put(r.tbl, next as Row);
      }
      ok = true;
    } finally { log = null; quiet = false; if (!ok) for (const r of [...rows].reverse()) if (r.before) db[r.tbl].set(r.id, r.before); else db[r.tbl].delete(r.id); }
    c.status = 'undone';
    const u = { id: uuid(), seq: ++seq, by: 'You', by_kind: 'owner', reason: 'Undo', status: 'applied', waits_for: [], undoes: id, created_at: now(), ops: [], touched: rows, results: [] };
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
    const items = all('activities').filter((a) => !a.retracted_at && (!ids || ids.has(a.id)) && (!p.kinds || p.kinds.includes(a.kind))).sort((a, b) => (a.at === b.at ? b.seq - a.seq : a.at < b.at ? 1 : -1)).slice(0, lim).map(entry);
    return { items, more: items.length === lim };
  }
  const reads: Record<string, (p: Json) => any> = {
    schema: () => ({ fields: Object.fromEntries(Object.keys(TBL).map((o) => [o, fieldsOf(o)])), pipelines: live('pipelines').sort((a, b) => a.position - b.position).map((p) => ({ id: p.id, name: p.name, stages: live('stages').filter((s) => s.pipeline_id === p.id).sort((a, b) => a.position - b.position) })), owners: [{ id: ownerId, name: 'You' }], ...settings }),
    list, timeline,
    record: (p) => {
      const o = p.object, id = liveId(o, p.id), r = db[TBL[o]].get(id)!;
      const links = o === 'task' ? [] : ENDS.filter((e) => e !== o).flatMap((e) => neighbours(o, id, e).map((x: Row) => ({ object: e, id: x.id, title: title(e, x.id), primary: all('links').some((l) => l.is_primary && l[`${o}_id`] === id && l[`${e}_id`] === x.id), info: { ...x, stage: db.stages.get(x.stage_id)?.name } })));
      return { object: o, record: out(o, r), moved: id !== p.id, links, open_tasks: o === 'task' ? null : list({ object: 'task', filter: { and: [{ field: `${o}_id`, value: id }, { field: 'status', op: 'neq', value: 'completed' }] } }).rows };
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
      const openDeals = live('deals').filter((d) => d.status === 'open'), since = (n: number) => new Date(Date.now() - n * 864e5).toISOString(), closed = live('deals').filter((d) => d.status !== 'open' && d.closed_at >= since(90)), won = closed.filter((d) => d.status === 'won');
      const due = live('tasks').filter((t) => t.due_at && t.due_at >= since(30) && t.due_at <= now()), done = due.filter((t) => t.status === 'completed'), rate = (a: number, b: number) => (b ? a / b : null);
      const groups = new Map<string, Json>();
      for (const d of openDeals) { const s = db.stages.get(d.stage_id)!, p = db.pipelines.get(d.pipeline_id)!, k = `${p.position}|${pad(s.position)}|${d.currency}`, g = groups.get(k) ?? { pipeline: p.name, stage: s.name, currency: d.currency, deals: 0, value: 0 }; g.deals++; g.value += d.amount ?? 0; groups.set(k, g); }
      return { date: today(), tasks: list({ object: 'task', limit: 20, filter: { and: [{ field: 'due_at', op: 'lte', value: today() }, { or: [{ field: 'status', value: 'pending' }, { and: [{ field: 'status', value: 'snoozed' }, { field: 'snoozed_until', op: 'past' }] }] }] } }),
        overdue: live('tasks').filter((t) => t.status === 'pending' && t.due_at && localDay(new Date(t.due_at)) < today()).length, pipeline: [...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, g]) => g),
        attention: openDeals.filter((d) => d.close_date && d.close_date < today()).map((d) => ({ id: d.id, title: d.name, close_date: d.close_date, why: 'past_close_date' })), recent: timeline({ limit: 15 }).items,
        reports: { conversion: { won: won.length, lost: closed.length - won.length, rate: rate(won.length, closed.length) }, velocity: { average_days: won.length ? Math.round((won.reduce((n, d) => n + (+new Date(d.closed_at) - +new Date(d.created_at)) / 864e5, 0) / won.length) * 10) / 10 : null }, task_completion: { due: due.length, completed: done.length, rate: rate(done.length, due.length) } },
        waiting: changes.filter((c) => c.status === 'pending').length };
    },
    duplicates: () => ['contact', 'company'].flatMap((o) => live(TBL[o]).flatMap((a, i, xs) => xs.slice(i + 1).flatMap((b) => {
      const why = matches(o, a).filter((m) => m.id === b.id).map((m) => `same ${m.same}`); return why.length ? [{ object: o, a: brief(o, a.id), b: brief(o, b.id), why: why.join(', ') }] : [];
    }))),
    changes: (p) => changes.filter((c) => (!p.status || c.status === p.status || (p.status === 'open' && ['pending', 'failed'].includes(c.status))) && (!p.by_kind || c.by_kind === p.by_kind)).reverse().slice(0, p.limit ?? 30).map(({ touched: _, ops: _o, results: _r, ...c }) => c),
    change: (p) => { const { touched, ...c } = change(p.id); return { ...c, rows: shown(touched) }; },
    bots: () => all('bots').map(({ key: _, ...b }) => b),
    views: () => all('views').sort((a, b) => (a.name < b.name ? -1 : 1)),
    settings: () => settings,
  };
  const manages: Record<string, (p: Json) => any> = {
    save_view: (p) => { live(TBL[p.object]).forEach((r) => passes(p.object, r, p.definition?.filter)); const old = all('views').find((v) => v.object === p.object && v.name === p.name), v = { id: old?.id ?? uuid(), object: p.object, name: p.name, definition: p.definition, pinned: !!p.pinned }; db.views.set(v.id, v); return { id: v.id }; },
    delete_view: (p) => { db.views.delete(p.id); return { ok: true }; },
    add_bot: (p) => { if (all('bots').some((b) => b.name.toLowerCase() === p.name.toLowerCase())) fail('taken: there is already a bot with that name'); const b = { id: uuid(), name: p.name, key: `crm_${uuid()}${uuid()}`.replaceAll('-', ''), can_write: p.can_write ?? true, created_at: now(), last_used_at: null as string | null, revoked_at: null, lookups_today: 0 }; db.bots.set(b.id, b); return { id: b.id, key: b.key }; },
    revoke_bot: (p) => { get('bots', p.id).revoked_at = now(); return { ok: true }; },
    set: (p) => {
      if (p.key === 'timezone') try { new Intl.DateTimeFormat('en', { timeZone: p.value }); } catch { fail('bad_value: unknown time zone'); }
      if (p.key === 'currency' && !/^[A-Z]{3}$/.test(p.value)) fail('bad_value: use a three-letter currency');
      if (p.key === 'bulk_limit' && !(Number.isInteger(p.value) && p.value >= 0 && p.value <= 1000)) fail('bad_value: use a whole number from 0 to 1000');
      settings[p.key] = p.value; return { [p.key]: p.value };
    },
  };

  for (const f of builtIn()) db.fields.set(f.id, f);
  run([{ op: 'create_pipeline', name: 'Sales', stages: ['New', 'Contacted', 'Meeting booked', 'Proposal sent', 'Won', 'Lost'] }]);

  return {
    /** The owner's calls. Answers are copies, as they would be over the network. */
    call(fn: string, a: Json): any {
      const pick = (m: Record<string, (p: Json) => any>) => (m[a.action] ?? fail(`unknown_action: ${a.action}`))(copy(a.args ?? {}));
      return copy(fn === 'read' ? pick(reads) : fn === 'manage' ? pick(manages) : fn === 'write' ? submit(a.ops, a.meta ?? {}) : fn === 'decide' ? decide(a.id, a.approve, a.note, a.ops) : undo(a.id));
    },
    /** A change sent with a bot's key. */
    bot(key: string, ops: Op[], meta: Json) {
      const b = all('bots').find((x) => x.key === key && !x.revoked_at) ?? fail('bad_key'); b.last_used_at = now(); b.lookups_today++; return submit(ops, meta, b);
    },
  };
}
