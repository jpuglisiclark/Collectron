import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cardTitle, SPORTS, type Card, type Me } from '../../shared/types.ts';
import { api, money, photoUrl, pref, setPref } from './api.ts';
import Editor from './Editor.tsx';
import ExportDialog from './ExportDialog.tsx';
import Scanner from './Scanner.tsx';

const TINT: Record<string, string> = { Baseball: '#1c5fb0', Basketball: '#b8480c', Football: '#23713a', Hockey: '#27708a', Soccer: '#6a35a8', Golf: '#4c6b1e', Racing: '#a51d2f' };
const FILTERS: [string, string, (c: Card) => boolean][] = [['all', 'All', () => true], ['review', 'Needs review', (c) => c.review], ...SPORTS.map((s) => [s, s, (c: Card) => c.sport === s] as [string, string, (c: Card) => boolean]), ['rookie', 'Rookies', (c) => c.rookie], ['graded', 'Graded', (c) => !!c.gradeCo]];

export default function App() {
  const [me, setMe] = useState<Me | null>(null), [cards, setCards] = useState<Card[] | null>(null), [err, setErr] = useState('');
  const [tab, setTab] = useState<'cards' | 'scan'>('cards');
  const [edit, setEdit] = useState<Partial<Card> | null>(null), [exp, setExp] = useState(false);
  const [q, setQ] = useState(''), [filt, setFilt] = useState('all'), [sort, setSort] = useState<string>(() => pref('sort', 'new')), [rows, setRows] = useState<boolean>(() => pref('rows', false)), [max, setMax] = useState(60);
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const timer = useRef(0);

  const load = useCallback(() => { setErr(''); Promise.all([api.me(), api.cards()]).then(([m, c]) => { setMe(m); setCards(c); }).catch((e) => setErr(e.message)); }, []);
  useEffect(load, [load]);
  const used = useCallback(() => { api.me().then(setMe).catch(() => {}); }, []);
  const put = useCallback((c: Card) => setCards((l) => (l!.some((x) => x.id === c.id) ? l!.map((x) => (x.id === c.id ? c : x)) : [c, ...l!])), []);
  const gone = useCallback((id: string) => setCards((l) => l!.filter((c) => c.id !== id)), []);
  const say = (text: string, undo?: () => void) => { setToast({ text, undo }); clearTimeout(timer.current); timer.current = window.setTimeout(() => setToast(null), undo ? 8000 : 4000); };

  const chips = useMemo(() => FILTERS.map(([k, l, f]) => ({ k, l, n: (cards ?? []).filter(f).length })).filter((x) => x.n), [cards]);
  const active = chips.some((x) => x.k === filt) ? filt : 'all';
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean), f = FILTERS.find((x) => x[0] === active)![2];
    const hay = (c: Card) => [c.player, c.sport, c.team, c.year, c.brand, c.set, c.number, c.parallel, c.serial, c.gradeCo, c.grade, c.cert, c.condition, c.location, c.notes, c.rookie && 'rookie rc', c.auto && 'autograph', c.relic && 'relic'].join(' ').toLowerCase();
    const l = (cards ?? []).filter((c) => f(c) && (!words.length || words.every((w) => hay(c).includes(w))));
    return l.sort((a, b) => sort === 'player' ? a.player.localeCompare(b.player) : sort === 'year' ? (parseInt(b.year) || 0) - (parseInt(a.year) || 0) || a.number.localeCompare(b.number, undefined, { numeric: true }) : sort === 'value' ? (b.value ?? 0) - (a.value ?? 0) : b.added - a.added);
  }, [cards, q, active, sort]);

  async function del(c: Card) {
    setEdit(null);
    try {
      await api.remove(c.id); gone(c.id);
      say('Card deleted.', () => { api.add(c).then((r) => put(r.card)).catch((e) => say(e.message)); });
    } catch (e) { say((e as Error).message); }
  }
  if (!cards || !me) return <div className="load"><h1>Card scanner</h1><p>{err || 'Opening your collection…'}</p>{err && <button className="go" onClick={() => location.reload()}>Try again</button>}</div>;
  const count = cards.reduce((a, c) => a + c.qty, 0), value = cards.reduce((a, c) => a + (c.value ?? 0) * c.qty, 0);

  return (
    <>
      {tab === 'scan' ? <Scanner keySet={me.keySet} onCard={put} onGone={gone} onType={setEdit} onUsed={used} /> : (
        <>
          <header><div className="wrap">
            <div className="top"><h1>Card scanner</h1><button onClick={() => setExp(true)}>Export</button></div>
            {count > 0 && <div className="tot"><div><b>{count.toLocaleString()}</b><span>cards</span></div><div><b>{cards.length.toLocaleString()}</b><span>different</span></div>{value > 0 && <div><b>{money(Math.round(value))}</b><span>estimated</span></div>}</div>}
          </div></header>
          <main className="wrap">
            {cards.length > 0 ? <>
              <div className="tools"><input id="q" type="search" placeholder="Search your cards" aria-label="Search your cards" value={q} onChange={(e) => { setQ(e.target.value); setMax(60); }} />
                <select aria-label="Sort by" value={sort} onChange={(e) => { setSort(e.target.value); setPref('sort', e.target.value); }}><option value="new">Newest</option><option value="player">Player</option><option value="year">Year</option><option value="value">Value</option></select>
                <button onClick={() => { setRows(!rows); setPref('rows', !rows); }}>{rows ? 'Grid' : 'List'}</button></div>
              <div className="chips">{chips.map((x) => <button key={x.k} aria-pressed={x.k === active} onClick={() => { setFilt(x.k); setMax(60); }}>{x.l} {x.n}</button>)}</div>
              <div id="list" className={rows ? 'rows' : ''}>{shown.slice(0, max).map((c) => {
                const bits = [c.parallel, c.serial, c.gradeCo && `${c.gradeCo} ${c.grade}`, c.rookie && 'Rookie', c.auto && 'Auto', c.relic && 'Relic', c.value !== null && money(c.value)].filter(Boolean).join(' · ');
                return <button key={c.id} className="card" style={{ background: TINT[c.sport] ?? '#5a4a66' }} onClick={() => setEdit(c)}>
                  <div className="pic"><i>{c.player.split(/\s+/).map((x) => x[0]).join('').slice(0, 2)}</i>{c.photo && <img loading="lazy" src={photoUrl(c.photo)} alt="" />}{c.review && <span className="tag">Review</span>}{c.qty > 1 && <span className="tag qty">×{c.qty}</span>}</div>
                  <div className="txt"><h3>{c.player}</h3><p>{cardTitle(c)}</p>{bits && <p>{bits}</p>}</div></button>;
              })}</div>
              {!shown.length && <p>No cards match. Try a different search or filter.</p>}
              {shown.length > max && <button className="more" onClick={() => setMax(max + 60)}>Show more</button>}
            </> : <section className="empty"><img src="/icon.png" alt="" width="150" height="150" /><h2>Scan your first card</h2><p>Hold a card in front of the camera and it’s added for you. {me.callsLimit > 0 && me.keySet && `You have ${Math.max(0, me.callsLimit - me.callsUsed)} lookups left this month.`}</p></section>}
          </main>
        </>
      )}
      {me.keySet && me.callsLimit > 0 && me.callsUsed >= me.callsLimit * 0.8 && <p className="low-calls">{Math.max(0, me.callsLimit - me.callsUsed)} CardSight lookups left this month</p>}
      <nav><button aria-pressed={tab === 'cards'} onClick={() => setTab('cards')}>Collection</button><button className="go" aria-pressed={tab === 'scan'} onClick={() => setTab('scan')}>Scan</button><button onClick={() => setEdit({ sport: 'Baseball' })}>Type in</button></nav>
      {edit && <Editor key={edit.id ?? 'new'} start={edit} keySet={me.keySet} onClose={() => { setEdit(null); used(); }} onDelete={del} onSave={(c) => { put(c); setEdit(null); say('Saved.'); used(); }} />}
      {exp && <ExportDialog all={cards} shown={shown} onCard={put} onClose={() => setExp(false)} />}
      {toast && <div className="toast" role="status"><span>{toast.text}</span>{toast.undo && <button onClick={() => { toast.undo!(); setToast(null); }}>Undo</button>}</div>}
    </>
  );
}
