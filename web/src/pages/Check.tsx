import { useState } from 'react';
import type { Json } from '../api';
import { day, hrefOf, useRead } from '../lib';
import { Empty, Problem, useApp } from '../ui';
import { Pages } from './Tasks';

const why = (x: Json) => (x.why === 'unreachable' ? (x.object === 'contact' ? 'No email or phone' : 'No phone or website') : x.confirmed_at ? `Last confirmed ${day(x.confirmed_at)}` : `Not confirmed since it was added ${day(x.since)}`);

/** People and companies whose details may be out of date. */
export function Check() {
  const [offset, setOffset] = useState(0), { data, error } = useRead('check', { limit: 50, offset }), { save } = useApp();
  return (
    <>
      <header className="page"><h1>Check details</h1></header>
      <Problem text={error} />
      {data && <p>Not confirmed for {data.days} days, or no way to reach them. Press "Still right" when nothing has changed, or open one to fix it. A bot can look these up too.</p>}
      <ul className="cards">{data?.rows.map((x: Json) => (
        <li key={x.id}><div><a href={hrefOf(x.object, x.id)}>{x.title}</a><small>{why(x)}{(x.phone || x.email || x.website) && ` · ${[x.phone, x.email, x.website].filter(Boolean).join(', ')}`}</small></div>
          {x.phone && <a className="button" href={`tel:${x.phone.replace(/[^\d+]/g, '')}`} aria-label={`Call ${x.title}`}>Call</a>}
          <button aria-label={`Still right: ${x.title}`} onClick={() => void save([{ op: 'confirm', object: x.object, id: x.id }], 'Marked as right')}>Still right</button></li>))}</ul>
      {data && !data.total && <Empty>Nothing to check.</Empty>}
      {data && data.total > 0 && <Pages total={data.total} offset={offset} size={50} set={setOffset} />}
    </>
  );
}
