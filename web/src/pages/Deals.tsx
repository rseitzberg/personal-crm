import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { Json } from '../api';
import { MANY, NAME, day, hrefOf, low, money, useDebounced, useRead, useStored } from '../lib';
import { CreatePanel, Problem, useApp } from '../ui';
import { FilterBuilder, type Group, countRules, toFilter } from './Filter';

export function Deals() {
  const { schema, save } = useApp(), [chosen, setPid] = useStored('crm.pipeline', ''), pipeline = schema.pipelines.find((p) => p.id === chosen) ?? schema.pipelines[0];
  const [q, setQ] = useState(''), dq = useDebounced(q), [group, setGroup] = useState<Group>({ all: true, rules: [] }), [filtering, setFiltering] = useState(false), [adding, setAdding] = useState(false);
  const [folded, setFolded] = useStored<string[]>('crm.folded', []), [over, setOver] = useState('');
  const { data, error } = useRead('board', { pipeline_id: pipeline?.id, q: dq, filter: toFilter(group) });
  const move = (id: string, stage_id: string, name: string) => void save([{ op: 'update', object: 'deal', id, values: { stage_id } }], `Moved to ${name}`);
  const n = countRules(group), sales = pipeline?.sales !== false;
  return (
    <>
      <header className="page"><h1>{sales ? MANY.deal : pipeline.name}</h1><a className="button" href="#/deals?as=table">Table</a><button className="main" onClick={() => setAdding(true)}>New {(pipeline?.item ?? NAME.deal).toLowerCase()}</button></header>
      <div className="tools">
        {schema.pipelines.length > 1 && <select aria-label="Pipeline" value={pipeline?.id} onChange={(e) => setPid(e.target.value)}>{schema.pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        <input type="search" placeholder={`Search ${low('deal', true)}`} aria-label={`Search ${low('deal', true)}`} value={q} onChange={(e) => setQ(e.target.value)} />
        <button aria-expanded={filtering} onClick={() => setFiltering(!filtering)}>Filter{n > 0 && ` (${n})`}</button>
      </div>
      {filtering && <FilterBuilder object="deal" group={group} set={setGroup} />}
      <Problem text={error} />
      <div className="board">{data?.stages.map((s: Json) => {
        const shut = folded.includes(s.id);
        return (
          <section key={s.id} aria-label={s.name} className={`stage ${s.kind}${shut ? ' shut' : ''}${over === s.id ? ' over' : ''}`}
            onDragOver={(e) => { e.preventDefault(); setOver(s.id); }} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver('')}
            onDrop={(e) => { e.preventDefault(); setOver(''); const [id, from] = e.dataTransfer.getData('text/plain').split(' '); if (id && from !== s.id) move(id, s.id, s.name); }}>
            <header><h2>{s.name}</h2><button className="icon" aria-label={`${shut ? 'Open' : 'Fold'} ${s.name}`} aria-expanded={!shut} onClick={() => setFolded(shut ? folded.filter((x) => x !== s.id) : [...folded, s.id])}>{shut ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}</button>
              <small>{s.count}{sales && <> · {Object.entries(s.totals).map(([c, v]) => money(v as number, c)).join(' + ') || money(0, schema.currency)}</>}</small></header>
            {!shut && <ul>{s.deals.map((x: Json) => (
              <li key={x.id} draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', `${x.id} ${s.id}`); e.dataTransfer.effectAllowed = 'move'; }}>
                <a href={hrefOf('deal', x.id)} draggable={false}>{x.name}</a>
                <p>{[money(x.amount, x.currency), x.close_date && `${sales ? 'closes' : 'by'} ${day(x.close_date)}`].filter(Boolean).join(' · ')}</p>
                {(x.links_.company || x.links_.contact) && <small>{[x.links_.company?.title, x.links_.contact?.title].filter(Boolean).join(', ')}</small>}
                <select aria-label={`Move ${x.name}`} value={s.id} onChange={(e) => move(x.id, e.target.value, e.target.selectedOptions[0].text)}>{data.stages.map((o: Json) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
              </li>))}{s.count > s.deals.length && <li className="none">{s.count - s.deals.length} more in the table</li>}</ul>}
          </section>);
      })}</div>
      {adding && <CreatePanel object="deal" start={{ pipeline_id: pipeline?.id }} onClose={() => setAdding(false)} />}
    </>
  );
}
