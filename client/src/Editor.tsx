import { useEffect, useRef, useState } from 'react';
import { blankCard, cardTitle, CONDITIONS, SPORTS, type Card, type CardData, type Parallel, type Price } from '../../shared/types.ts';
import { api, money, photoUrl, pref, shrink } from './api.ts';
import { versionOf } from './Scanner.tsx';

interface Props { start: Partial<Card>; keySet: boolean; onSave: (c: Card) => void; onDelete: (c: Card) => void; onClose: () => void }

export default function Editor({ start, keySet, onSave, onDelete, onClose }: Props) {
  const dlg = useRef<HTMLDialogElement>(null), file = useRef<HTMLInputElement>(null);
  const [c, setC] = useState<Record<string, any>>(() => ({ ...blankCard(), ...start, qty: String(start.qty ?? 1), paid: start.paid ?? '', value: start.value ?? '' }));
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const [q, setQ] = useState(''), [hits, setHits] = useState<Partial<CardData>[] | null>(null);
  const [vers, setVers] = useState<Parallel[] | null>(null), [price, setPrice] = useState<Price | null>(null);
  useEffect(() => { dlg.current!.showModal(); }, []);
  const set = (p: Record<string, any>) => setC((o) => ({ ...o, ...p }));
  /** Changing what the card is breaks its link to CardSight, so prices can't come from the wrong card. */
  const identity = ['player', 'year', 'brand', 'set', 'number'];
  const typed = (k: string, v: any) => { set({ [k]: v, ...(k === 'value' ? { valueAt: null } : {}), ...(identity.includes(k) ? { csId: '', parallelId: '' } : {}), ...(k === 'parallel' ? { parallelId: '' } : {}) }); if (identity.includes(k)) setVers(null); if ([...identity, 'parallel', 'gradeCo', 'grade'].includes(k)) setPrice(null); };
  const run = async (fn: () => Promise<void>) => { setErr(''); setBusy(true); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };

  const save = () => run(async () => { const body = { ...c, review: false } as any; onSave(start.id ? await api.edit(start.id, body) : (await api.add(body)).card); });
  const find = () => run(async () => setHits(await api.search(q, pref('segment', 'baseball'))));
  const take = (h: Partial<CardData>) => { const { serial, rookie, auto, relic, ...known } = h; set({ ...known, parallel: '', parallelId: '' }); setHits(null); setVers(null); setPrice(null); };
  const getPrice = () => run(async () => { const p = await api.price(c); setPrice(p); if (p.median !== null) set({ value: p.median, valueAt: Date.now() }); });

  const Field = ({ k, label, w = '', mode }: { k: string; label: string; w?: string; mode?: 'numeric' | 'decimal' }) => (
    <label className={w}>{label}<input id={`f-${k}`} value={c[k]} inputMode={mode} autoComplete="off" autoCorrect="off" spellCheck={false} onChange={(e) => typed(k, e.target.value)} /></label>
  );
  const Pick = ({ k, label, list }: { k: string; label: string; list: string[] }) => (
    <label>{label}<select id={`f-${k}`} value={c[k]} onChange={(e) => typed(k, e.target.value)}><option value="">Not set</option>{list.map((o) => <option key={o}>{o}</option>)}</select></label>
  );
  const ebay = `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent([c.year, c.brand, c.set, c.player, c.number && `#${c.number}`, c.parallel, c.gradeCo, c.grade].filter(Boolean).join(' '))}&LH_Sold=1&LH_Complete=1`;

  return (
    <dialog ref={dlg} className="sheet" onCancel={(e) => { e.preventDefault(); onClose(); }} aria-labelledby="edT">
      <div className="dh"><h2 id="edT">{start.id ? 'Edit card' : 'New card'}</h2><button onClick={onClose}>Cancel</button></div>
      <div className="db">
        <button className="shot" onClick={() => file.current!.click()}>{c.photo ? <img src={photoUrl(c.photo)} alt="Your card" /> : null}<span>{c.photo ? 'Change photo' : 'Add a photo'}</span></button>
        <input ref={file} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) run(async () => set({ photo: (await api.photo(await shrink(f))).photo })); }} />
        {keySet && <form className="find" onSubmit={(e) => { e.preventDefault(); find(); }}><input id="find" type="search" aria-label="Find the card" placeholder="Find it: 1973 Topps Clemente" value={q} onChange={(e) => setQ(e.target.value)} /><button disabled={busy || q.trim().length < 2}>Find</button></form>}
        {hits && <div className="hits">{hits.length ? hits.map((h) => <button key={h.csId} onClick={() => take(h)}><b>{h.player}</b><small>{cardTitle(h)}</small></button>) : <p>Nothing found. Try fewer words, or type the details in below.</p>}</div>}
        <div className="fields">
          {Field({ k: 'player', label: 'Player', w: 'w6' })}
          {Pick({ k: 'sport', label: 'Sport', list: SPORTS })}{Field({ k: 'team', label: 'Team' })}
          {Field({ k: 'year', label: 'Year', w: 'w2' })}{Field({ k: 'brand', label: 'Brand', w: 'w2' })}{Field({ k: 'number', label: 'Card number', w: 'w2' })}
          {Field({ k: 'set', label: 'Set', w: 'w6' })}
          {Field({ k: 'parallel', label: 'Parallel or insert' })}{Field({ k: 'serial', label: 'Serial number' })}
          {keySet && c.csId && <div className="w6">{vers ? <div className="btns"><button onClick={() => { set({ parallel: '', parallelId: '' }); setVers(null); setPrice(null); }}>Base</button>{vers.map((p) => <button key={p.id} onClick={() => { set(versionOf(p)); setVers(null); setPrice(null); }}>{p.name}{p.numberedTo ? ` /${p.numberedTo}` : ''}</button>)}{!vers.length && <span>No other versions listed.</span>}</div> : <button disabled={busy} onClick={() => run(async () => setVers(await api.parallels(c.csId)))}>Choose version</button>}</div>}
          <div className="ck w6">{[['rookie', 'Rookie'], ['auto', 'Autograph'], ['relic', 'Relic']].map(([k, l]) => <label key={k}><input type="checkbox" checked={!!c[k]} onChange={(e) => set({ [k]: e.target.checked })} />{l}</label>)}</div>
          {Field({ k: 'gradeCo', label: 'Grading company', w: 'w2' })}{Field({ k: 'grade', label: 'Grade', w: 'w2' })}{Field({ k: 'cert', label: 'Cert number', w: 'w2' })}
          <h3 className="w6">Your copy</h3>
          {Pick({ k: 'condition', label: 'Condition', list: CONDITIONS })}{Field({ k: 'qty', label: 'Quantity', mode: 'numeric' })}
          {Field({ k: 'paid', label: 'Price paid ($)', mode: 'decimal' })}{Field({ k: 'value', label: 'Estimated value ($)', mode: 'decimal' })}
          <div className="w6 pr">
            {keySet && c.csId && <button disabled={busy} onClick={getPrice}>Update from recent sales</button>}
            {c.player && <a href={ebay} target="_blank" rel="noopener noreferrer">Sold on eBay</a>}
            {price && <p>{price.median === null ? 'No auction sales found in the last year.' : `Middle of ${price.count} auction sale${price.count > 1 ? 's' : ''} in the last year. Lowest ${money(price.low!)}, highest ${money(price.high!)}.`}</p>}
            {!price && c.valueAt && <p>From auction sales, checked {new Date(c.valueAt).toLocaleDateString()}.</p>}
          </div>
          {Field({ k: 'location', label: 'Where it is kept', w: 'w6' })}
          <label className="w6">Notes<textarea id="f-notes" rows={3} value={c.notes} onChange={(e) => typed('notes', e.target.value)} /></label>
        </div>
        {start.id && <button className="del" onClick={() => onDelete(start as Card)}>Delete card</button>}
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="df"><button className="go" disabled={busy || !String(c.player).trim()} onClick={save}>Save</button></div>
    </dialog>
  );
}
