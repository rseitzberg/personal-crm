import type { Json } from '../api';
import { MANY, day, low, money, useRead } from '../lib';
import { Empty, Problem } from '../ui';
import { News } from './News';
import { Touch } from './Touch';
import { TaskRow } from './Tasks';
import { Entry } from './Timeline';

const pct = (n: number | null) => (n == null ? '—' : `${Math.round(n * 100)}%`);
export function Home() {
  const { data: d, error } = useRead('dashboard');
  if (!d) return <Problem text={error} />;
  const lines = d.pipeline as Json[], max = Math.max(...lines.map((l) => l.value), 1), pipes = [...new Set(lines.map((l) => l.pipeline))], r = d.reports;
  return (
    <>
      <h1>{new Date(`${d.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h1>
      <Touch t={d.touch} today={d.date} />
      {d.waiting > 0 && <p className="notice"><a href="#/review">{d.waiting === 1 ? '1 change from a bot is' : `${d.waiting} changes from bots are`} waiting for you</a></p>}
      {d.check_total > 0 && <p className="notice"><a href="#/check">{d.check_total === 1 ? '1 record has' : `${d.check_total} records have`} details to check</a></p>}
      <News />
      <div className="home">
        <section>
          <h2>Due today{d.overdue > 0 && <small className="late"> {d.overdue} overdue</small>}</h2>
          <ul className="tasks">{d.tasks.rows.map((t: Json) => <TaskRow key={t.id} t={t} />)}</ul>
          {!d.tasks.rows.length && <Empty>Nothing due. <a href="#/tasks">See all tasks</a></Empty>}
          {d.tasks.total > d.tasks.rows.length && <a href="#/tasks">See all {d.tasks.total}</a>}
        </section>
        <section>
          <h2>Open {low('deal', true)}</h2>
          {pipes.map((p) => <div key={p}>{pipes.length > 1 && <h3>{p}</h3>}<table className="bars"><tbody>{lines.filter((l) => l.pipeline === p).map((l) => (
            <tr key={l.stage + l.currency}><th scope="row">{l.stage}</th><td><i style={{ width: `${(l.value / max) * 100}%` }} /></td><td>{l.deals}</td><td>{money(l.value, l.currency)}</td></tr>))}</tbody></table></div>)}
          {!lines.length && <Empty>No open {low('deal', true)}.</Empty>}
          {[...new Set((d.other_pipelines as Json[]).map((l) => l.pipeline as string))].map((p) => <div key={p}><h3>{p}</h3><ul className="plain">{d.other_pipelines.filter((l: Json) => l.pipeline === p).map((l: Json) => <li key={l.stage}>{l.stage} <small>{l.deals}</small></li>)}</ul></div>)}
          {d.attention.length > 0 && <><h3>Needs attention</h3><ul className="plain">{d.attention.map((x: Json) => (
            <li key={x.id}><a href={`#/deals/${x.id}`}>{x.title}</a> <small>{x.why === 'past_close_date' ? `close date was ${day(x.close_date)}` : 'nothing for two weeks'}</small></li>))}</ul></>}
        </section>
        <section>
          <h2>Reports</h2>
          <dl className="numbers">
            <div><dt>{MANY.deal} won, 90 days</dt><dd>{pct(r.conversion.rate)}</dd><small>{r.conversion.won} won, {r.conversion.lost} lost</small></div>
            <div><dt>Days to win</dt><dd>{r.velocity.average_days ?? '—'}</dd><small>average, 90 days</small></div>
            <div><dt>Tasks finished, 30 days</dt><dd>{pct(r.task_completion.rate)}</dd><small>{r.task_completion.completed} of {r.task_completion.due} due</small></div>
          </dl>
        </section>
        <section>
          <h2>Recent activity <small><a href="#/activity">See all</a></small></h2>
          <ul className="timeline">{d.recent.map((a: Json) => <Entry key={a.id} a={a} />)}</ul>
          {!d.recent.length && <Empty>Nothing yet. <a href="#/contacts">Add your first contact</a></Empty>}
        </section>
      </div>
    </>
  );
}
