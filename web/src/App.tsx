import { Activity as Pulse, BadgeCheck, Building2, CheckSquare, Ellipsis, FileUp, CalendarDays, Handshake, Home as HomeIcon, Inbox, Layers, Mail, PanelLeft, Phone, Search, Settings as Gear, Users, Workflow as Flow } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type Json, type Obj, type Session, api, explain, manage, tick } from './api';
import { MANY, OBJ, PLURAL, callThem, low, type Schema, go, hrefOf, useDebounced, useRead, useRoute, useStored } from './lib';
import { Activity } from './pages/Activity';
import { Book } from './pages/Book';
import { CallPage, Calls } from './pages/Calls';
import { Check } from './pages/Check';
import { Deals } from './pages/Deals';
import { Emails } from './pages/Emails';
import { Home } from './pages/Home';
import { Import } from './pages/Import';
import { Meetings } from './pages/Meetings';
import { RecordPage } from './pages/Record';
import { Review } from './pages/Review';
import { Segments } from './pages/Segments';
import { Settings } from './pages/Settings';
import { SignIn } from './pages/SignIn';
import { TablePage } from './pages/Table';
import { Tasks } from './pages/Tasks';
import { Workflows } from './pages/Workflows';
import { AppProvider, Problem } from './ui';

export function App() {
  const { parts } = useRoute();
  // the one page for people outside: it never asks who they are
  return parts[0] === 'book' && parts[1] ? <Book key={parts[1]} slug={parts[1]} /> : <Inside />;
}

function Inside() {
  const [s, set] = useState<Session | null>(null), [error, setError] = useState('');
  const check = () => api().session().then((x) => { setError(''); set(x); }, (e) => { setError(explain(e)); set({ state: 'out' }); });
  useEffect(() => { void check(); }, []);
  if (!s) return <p className="center">Opening Quorumplane CRM…</p>;
  if (s.state !== 'in') return <SignIn step={s.state} error={error} done={check} />;
  return <Shell />;
}

const NAV = [['', 'Home', HomeIcon], ['activity', 'Activity', Pulse], ['contacts', 'Contacts', Users], ['companies', 'Companies', Building2], ['deals', 'Deals', Handshake], ['tasks', 'Tasks', CheckSquare], ['calls', 'Calls', Phone], ['review', 'Review', Inbox], ['check', 'Check details', BadgeCheck], ['segments', 'Segments', Layers], ['meetings', 'Meetings', CalendarDays], ['emails', 'Emails', Mail], ['workflows', 'Workflows', Flow], ['import', 'Import', FileUp], ['settings', 'Settings', Gear]] as const;
// a phone has room for five and the rest behind More
const REST = ['activity', 'companies', 'deals', 'check', 'segments', 'meetings', 'emails', 'workflows', 'import', 'settings'];

function Shell() {
  const { data: schema, error } = useRead<Schema>('schema'), { data: waiting } = useRead<Json[]>('changes', { status: 'open', limit: 100 }), { data: views } = useRead<Json[]>('views');
  const { parts, query } = useRoute(), [small, setSmall] = useStored('crm.small', false);
  const [page = '', id] = parts, obj = OBJ[page];
  useEffect(() => { document.querySelector('main')?.scrollTo(0, 0); }, [page, id]);
  useEffect(() => { const run = () => void tick().catch(() => {}); run(); const t = setInterval(run, 60_000); return () => clearInterval(t); }, []);
  if (!schema) return error ? <p className="center" role="alert">{error}</p> : <p className="center">Opening Quorumplane CRM…</p>;
  callThem(schema.names);
  const nav = NAV.map(([p, label, Icon]) => [p, OBJ[p] ? MANY[OBJ[p]] : label, Icon] as const);
  const pinned = (views ?? []).filter((v) => v.pinned);
  return (
    <AppProvider schema={schema}>
      <div className={small ? 'shell small' : 'shell'}>
        <nav aria-label="Main">
          <button className="icon fold" aria-label={small ? 'Widen the menu' : 'Narrow the menu'} onClick={() => setSmall(!small)}><PanelLeft size={20} /></button>
          <b className="brand">Quorumplane CRM</b>
          {nav.map(([p, label, Icon]) => (
            <a key={p} href={`#/${p}`} className={REST.includes(p) ? 'rest' : undefined} aria-current={page === p ? 'page' : undefined} title={label}>
              <Icon size={20} aria-hidden /><span>{label}</span>
              {p === 'review' && !!waiting?.length && <b className="count" aria-label={`${waiting.length} waiting`}>{waiting.length}</b>}
            </a>))}
          <a href="#/more" className="more" aria-current={page === 'more' || REST.includes(page) ? 'page' : undefined}><Ellipsis size={20} aria-hidden /><span>More</span></a>
          {!!pinned.length && <div className="pins"><h2>Pinned</h2>{pinned.map((v) => <a key={v.id} href={viewHref(v)}><span>{v.name}</span></a>)}</div>}
        </nav>
        <div className="body">
          <div className="top"><GlobalSearch />{api().demo && <span className="demo">Made-up data. A reload starts over. Version of {new Date(__BUILT__).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.</span>}</div>
          <main>
            {page === '' ? <Home /> : page === 'activity' ? <Activity query={query} /> : page === 'tasks' ? <Tasks query={query} /> : page === 'review' ? <Review id={id} /> : page === 'calls' ? (id ? <CallPage key={id} id={id} /> : <Calls />) : page === 'check' ? <Check /> : page === 'settings' ? <Settings tab={id} /> : page === 'segments' ? <Segments /> : page === 'import' ? <Import /> : page === 'meetings' ? <Meetings tab={id} /> : page === 'emails' ? <Emails key={id} id={id} /> : page === 'workflows' ? <Workflows key={id} id={id} />
              : page === 'more' ? <><h1>More</h1><ul className="menu">{nav.filter(([p]) => REST.includes(p)).map(([p, label, Icon]) => <li key={p}><a href={`#/${p}`}><Icon size={20} aria-hidden /> {label}</a></li>)}{pinned.map((v) => <li key={v.id}><a href={viewHref(v)}>{v.name}</a></li>)}</ul></>
              : obj && id ? <RecordPage key={id} object={obj} id={id} /> : page === 'deals' && query.get('as') !== 'table' && !query.get('view') && !query.get('segment') ? <Deals />
              : obj ? <TablePage key={page + query.toString()} object={obj} query={query} views={(views ?? []).filter((v) => v.object === obj)} /> : <Problem text="There is no such page." />}
          </main>
        </div>
      </div>
    </AppProvider>
  );
}

const viewHref = (v: Json) => `#/${PLURAL[v.object as Obj]}?view=${v.id}`;

function GlobalSearch() {
  const [q, set] = useState(''), dq = useDebounced(q), { data } = useRead<Json[]>(dq.trim() ? 'search' : null, { q: dq });
  return (
    <div className="search picker" onKeyDown={(e) => { if (e.key === 'Escape') set(''); if (e.key === 'Enter' && data?.length) { go(hrefOf(data[0].object, data[0].id)); set(''); } }}>
      <Search size={18} aria-hidden /><input type="search" placeholder="Search everything" aria-label="Search everything" value={q} onChange={(e) => set(e.target.value)} />
      {dq.trim() && q.trim() && data && <ul>{data.map((h) => <li key={h.id}><a href={hrefOf(h.object, h.id)} onClick={() => set('')}>{h.title}<small>{low(h.object)}{h.detail ? `, ${h.detail}` : ''}</small></a></li>)}{!data.length && <li className="none">Nothing found</li>}</ul>}
    </div>
  );
}
export const togglePin = (v: Json) => manage('save_view', { object: v.object, name: v.name, definition: v.definition, pinned: !v.pinned });
