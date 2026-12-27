import { useEffect, useRef, useState } from 'react';
import { blankCard, cardTitle, CONDITIONS, type Card, type CardData, type Parallel, type Price } from '../../shared/types.ts';
import { api, money, photoUrl, priced } from './api.ts';
import { versionOf } from './Scanner.tsx';
import TakePhoto from './TakePhoto.tsx';

interface Props {
  start: Partial<Card>;
  keySet: boolean;
  /** Manual Search is a tab, not a dialog, and stays mounted while another tab is shown. */
  page?: boolean;
  shown?: boolean;
  onSave: (c: Card) => void;
  onDelete?: (c: Card) => void;
  onUsed: () => void;
  /** Cancels a dialog; clears the page. */
  onClose: () => void;
}

/** Edits a saved card, or adds one by Manual Search. What the card is comes only from CardSight. */
export default function Editor({ start, keySet, page, shown = true, onSave, onDelete, onUsed, onClose }: Props) {
  const dlg = useRef<HTMLDialogElement>(null);
  // Fields being typed in are text until the server cleans them.
  const [c, setC] = useState<Record<string, any>>(() => ({ ...blankCard(), ...start, qty: String(start.qty ?? 1), value: start.value ?? '' }));
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false), [taking, setTaking] = useState<'photo' | 'back' | null>(null);
  const [q, setQ] = useState(() => (start.id || start.player ? '' : start.set ? cardTitle(start) : '')), [hits, setHits] = useState<Partial<CardData>[] | null>(null);
  const [vers, setVers] = useState<Parallel[] | null>(null), [price, setPrice] = useState<(Price & { wide: boolean }) | null>(null);
  useEffect(() => { dlg.current?.showModal(); }, []);
  useEffect(() => { if (!shown) setTaking(null); }, [shown]);
  const set = (p: Record<string, any>) => setC((o) => ({ ...o, ...p }));
  const run = async (fn: () => Promise<void>) => { setErr(''); setBusy(true); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); onUsed(); } };

  const save = () => run(async () => { const body = { ...c, review: false } as any; onSave(start.id ? await api.edit(start.id, body) : (await api.add(body)).card); });
  const find = () => run(async () => setHits(await api.search(q, '')));
  const lookUp = (wide: boolean) => run(async () => { const p = await api.price(c, wide); setPrice({ ...p, wide }); if (p.value !== null || c.value === '') set({ ...priced(p), value: p.value ?? '' }); });
  /** A different card or version makes the old price wrong, so drop it. A new one comes with the next batch, or from the button. */
  const become = (p: Record<string, any>) => {
    set({ ...p, value: '', valueAt: null, valueNote: '' }); setHits(null); setVers(null); setPrice(null);
  };
  const take = ({ serial, rookie, auto, relic, ...known }: Partial<CardData>) => become({ ...known, parallel: '', parallelId: '', ...(known.csId === c.csId ? {} : { serial: '' }) });
  const ebay = `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent([c.year, c.brand, c.set, c.player, c.number && `#${c.number}`, c.parallel, c.gradeCo, c.grade].filter(Boolean).join(' '))}&LH_Sold=1&LH_Complete=1`;
  const version = [c.parallel, c.gradeCo && `${c.gradeCo} ${c.grade}`, c.cert && `cert ${c.cert}`].filter(Boolean).join(' · ');

  const body = (
    <>
      <div className="dh">{page ? <h1>Manual Search</h1> : <h2>Edit card</h2>}{page ? (c.player || c.photo || hits) && <button disabled={busy} onClick={onClose}>Clear</button> : <button onClick={onClose}>Cancel</button>}</div>
      <div className="db">
        {(c.player || c.photo) && <div className="shots">{([['photo', 'front'], ['back', 'back']] as const).map(([k, side]) => <button key={k} className="shot" disabled={busy} onClick={() => setTaking(k)}>{c[k] ? <img src={photoUrl(c[k])} alt={`The ${side} of your card`} /> : null}<span>{c[k] ? 'Change' : 'Add'} {side} photo</span></button>)}</div>}
        {keySet ? <form className="find" onSubmit={(e) => { e.preventDefault(); find(); }}><input name="find" type="search" aria-label="Manually search" placeholder="Manually search" autoComplete="off" autoCorrect="off" value={q} onChange={(e) => setQ(e.target.value)} /><button disabled={busy || q.trim().length < 2}>Search</button></form> : !start.id && <p>Manual Search needs a CardSight API key on the server.</p>}
        {!c.player && !hits && keySet && <p className="basis">Try the year, set and player, or the card number.</p>}
        {hits && <div className="hits">{hits.length ? hits.map((h) => <button key={h.csId} disabled={busy} onClick={() => take(h)}><b>{h.player}</b><small>{[cardTitle(h), h.sport].filter(Boolean).join(' · ')}</small></button>) : <p>Nothing found. Try fewer words.</p>}</div>}
        {c.player && <div className="fields">
          <div className="info w6"><h3>{c.player}</h3><p>{cardTitle(c)}</p>{(c.team || c.sport) && <p>{[c.team, c.sport].filter(Boolean).join(' · ')}</p>}{version && <p>{version}</p>}</div>
          {keySet && c.csId && <div className="w6">{vers ? <div className="btns"><button disabled={busy} onClick={() => become({ parallel: '', parallelId: '' })}>Base</button>{vers.map((p) => <button key={p.id} disabled={busy} onClick={() => become(versionOf(p))}>{p.name}{p.numberedTo ? ` /${p.numberedTo}` : ''}</button>)}{!vers.length && <span>No other versions listed.</span>}</div> : <button disabled={busy} onClick={() => run(async () => setVers(await api.parallels(c.csId)))}>Choose version</button>}</div>}
          <div className="ck w6">{[['rookie', 'Rookie'], ['auto', 'Autograph'], ['relic', 'Relic']].map(([k, l]) => <label key={k}><input type="checkbox" checked={!!c[k]} onChange={(e) => set({ [k]: e.target.checked })} />{l}</label>)}</div>
          <label>Condition<select name="f-condition" value={c.condition} onChange={(e) => set({ condition: e.target.value })}><option value="">Not set</option>{CONDITIONS.map((o) => <option key={o}>{o}</option>)}</select></label>
          <label>Quantity<input name="f-qty" value={c.qty} inputMode="numeric" autoComplete="off" onChange={(e) => set({ qty: e.target.value })} /></label>
          <label>Serial number<input name="f-serial" value={c.serial} autoComplete="off" autoCorrect="off" onChange={(e) => set({ serial: e.target.value })} /></label>
          <label>Estimated value ($)<input name="f-value" value={c.value} inputMode="decimal" autoComplete="off" onChange={(e) => { set({ value: e.target.value, valueAt: null, valueNote: '' }); setPrice(null); }} /></label>
          <div className="w6 pr">
            {keySet && c.csId && <button disabled={busy} onClick={() => lookUp(false)}>{c.value === '' ? 'Get price now' : 'Update price'}</button>}
            {keySet && c.csId && c.value === '' && c.valueAt && !price?.wide && <button disabled={busy} onClick={() => lookUp(true)}>Search wider</button>}
            <a href={ebay} target="_blank" rel="noopener noreferrer">Sold on eBay</a>
            {price ? <p>{price.value === null ? `${price.note}.` : `Based on ${price.note}.${price.low !== price.high ? ` Prices seen: ${money(price.low!)} to ${money(price.high!)}.` : ''}${price.basis === 'sales' ? '' : ' Treat this as a rough guide.'}`}</p>
              : c.valueAt && <p>{c.valueNote ? (c.value === '' ? `${c.valueNote}. ` : `Based on ${c.valueNote}. `) : ''}Checked {new Date(c.valueAt).toLocaleDateString()}.</p>}
          </div>
        </div>}
        {start.id && <button className="del" onClick={() => onDelete!(start as Card)}>Delete card</button>}
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      {c.player && <div className="df"><button className="go" disabled={busy} onClick={save}>{start.id ? 'Save' : 'Add to collection'}</button></div>}
      {taking && <TakePhoto side={taking === 'back' ? 'back' : 'front'} onClose={() => setTaking(null)} onPhoto={(get) => { setTaking(null); run(async () => { const { photo } = await api.photo(await get()); set({ [taking]: photo }); }); }} />}
    </>
  );
  return page ? <div className="page" style={shown ? undefined : { display: 'none' }}>{body}</div>
    : <dialog ref={dlg} className="sheet" aria-label="Edit card" onCancel={(e) => { e.preventDefault(); if (taking) setTaking(null); else onClose(); }}>{body}</dialog>;
}
