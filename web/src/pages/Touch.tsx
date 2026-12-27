import type { Json } from '../api';
import { day } from '../lib';

const name = (x: Json) => <a href={`#/contacts/${x.id}`}>{x.title}</a>;
const call = (x: Json) => x.phone && <a className="button" href={`tel:${x.phone.replace(/[^\d+]/g, '')}`} aria-label={`Call ${x.title}`}>Call</a>;
/** Whose birthday is near, and who has not been called, written to or met for longer than planned. */
export function Touch({ t }: { t: Json }) {
  if (!t.birthdays.length && !t.due.length) return null;
  return (
    <section>
      <h2>Keep in touch</h2>
      <ul className="cards">
        {t.birthdays.map((x: Json) => <li key={`b${x.id}`}><div>{name(x)}<small>Birthday {day(x.on)}{x.turns > 0 && x.turns < 120 && `, turns ${x.turns}`}</small></div>{call(x)}</li>)}
        {t.due.map((x: Json) => <li key={x.id}><div>{name(x)}<small>{x.last_at ? `Last in touch ${day(x.last_at.slice(0, 10))}` : 'Not in touch yet'}, planned every {x.every} days</small></div>{call(x)}</li>)}
      </ul>
      {t.due_total > t.due.length && <p><small>And {t.due_total - t.due.length} more.</small></p>}
    </section>
  );
}
