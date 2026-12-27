import { useState } from 'react';
import type { Json } from '../api';
import { day } from '../lib';
import { Empty } from '../ui';

const inDays = (on: string, today: string) => { const n = Math.round((Date.parse(on) - Date.parse(today)) / 864e5); return n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days, ${day(on)}`; };
/** Whose birthday or other date is near, and who has not been called, written to or met for longer than planned. */
export function Touch({ t, today }: { t: Json; today: string }) {
  const [all, setAll] = useState(false);
  const days = [...t.birthdays.map((x: Json) => ({ ...x, key: `b${x.id}`, text: `Birthday ${inDays(x.on, today)}${x.turns > 0 && x.turns < 120 ? `, turns ${x.turns}` : ''}` })),
    ...t.dates.map((x: Json) => ({ ...x, key: `d${x.id}${x.what}`, text: `${x.what} ${inDays(x.on, today)}${x.years > 0 && x.years < 120 ? `, ${x.years} ${x.years === 1 ? 'year' : 'years'}` : ''}` }))].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
  const rows = [...days,
    ...t.due.map((x: Json) => ({ ...x, key: x.id, text: `${x.last_at ? `Last in touch ${day(x.last_at.slice(0, 10))}` : 'Not in touch yet'}, planned every ${x.every} days` }))] as Json[], shown = all ? rows : rows.slice(0, 5);
  return (
    <section>
      <h2>Dates and keeping in touch</h2>
      <ul className="cards">{shown.map((x) => <li key={x.key}><div><a href={`#/contacts/${x.id}`}>{x.title}</a><small>{x.text}</small></div>
        {x.phone && <a className="button" href={`tel:${x.phone.replace(/[^\d+]/g, '')}`} aria-label={`Call ${x.title}`}>Call</a>}</li>)}</ul>
      {rows.length > shown.length && <button className="link" onClick={() => setAll(true)}>Show {rows.length - shown.length} more</button>}
      {all && t.due_total > t.due.length && <p><small>And {t.due_total - t.due.length} more.</small></p>}
      {!rows.length && <Empty>No birthdays or other dates in the next two weeks, and nobody to catch up with. To be reminded, open a contact and fill in "Keep in touch every (days)".</Empty>}
    </section>
  );
}
