import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { cardTitle, SEGMENTS, type Card, type CardData, type Match, type Parallel } from '../../shared/types.ts';
import { api, MAX_SIDE, money, photoUrl, pref, priced, setPref, shrink, toJpeg } from './api.ts';
import { crop, draw, useCamera } from './camera.ts';
import { grey, Steady } from './steady.ts';

/** One line in the strip of what's been scanned this session. */
export interface Item {
  key: number;
  state: 'busy' | 'added' | 'choose' | 'version' | 'none' | 'error' | 'same' | 'undone';
  text?: string;
  /** Why a card wasn't recognized, if CardSight said. */
  hint?: string;
  photo?: string;
  back?: string;
  /** The only card in its photo, so its back can be scanned too. */
  alone?: boolean;
  match?: Match;
  card?: Card;
  merged?: boolean;
  /** A photo of the back is being saved. */
  saving?: boolean;
}
let nextKey = 1;
const MARGIN = 0.12;
interface Props {
  keySet: boolean;
  /** Claude reads the cards, so there's no sport to choose. */
  reader: boolean;
  /** CardSight lookups left this month; null when there's no limit. */
  left: number | null;
  low: boolean;
  /** Kept by the app, so the list survives a visit to another tab. */
  items: Item[];
  setItems: Dispatch<SetStateAction<Item[]>>;
  onCard: (c: Card) => void;
  onGone: (id: string) => void;
  onType: (c: Partial<CardData>, key: number) => void;
  onUsed: () => void;
}

export default function Scanner({ keySet, reader, left, low, items, setItems, onCard, onGone, onType, onUsed }: Props) {
  const video = useRef<HTMLVideoElement>(null), frame = useRef<HTMLDivElement>(null), file = useRef<HTMLInputElement>(null);
  const cam = useCamera(video, keySet);
  const [auto, setAuto] = useState<boolean>(() => pref('auto', true));
  const [prices, setPrices] = useState<boolean>(() => pref('prices', true));
  const [segment, setSegment] = useState<string>(() => pref('segment', ''));
  const [flash, setFlash] = useState(0);
  const steady = useRef(new Steady()), flying = useRef(0), lastId = useRef(items.find((i) => i.state === 'added' || i.state === 'version')?.card?.csId ?? '');
  /** The card whose back is photographed next. Scanning waits until that's done or cancelled. */
  const [backFor, setBackFor] = useState<Item | null>(null);
  const live = useRef({ auto, prices, segment, backFor }); live.current = { auto, prices, segment, backFor };

  const patch = (key: number, p: Partial<Item>) => setItems((l) => l.map((i) => (i.key === key ? { ...i, ...p } : i)));

  async function snap() {
    if (!video.current?.videoWidth) return;
    const a = crop(video.current, frame.current!, backFor ? 0.04 : MARGIN), k = Math.min(1, MAX_SIDE / a.h), { c } = draw(video.current, a.w * k, a.h * k, a);
    setFlash((n) => n + 1);
    if (backFor) saveBack(backFor, () => toJpeg(c)); else scan(await toJpeg(c), true);
  }
  const look = () => { const { g, c } = draw(video.current!, 32, 44, crop(video.current!, frame.current!, MARGIN)); return grey(g.getImageData(0, 0, c.width, c.height).data); };
  function shutter() {
    if (!video.current?.videoWidth) return;
    // Remember this view, so a back left in the frame isn't scanned as the next card.
    if (backFor) steady.current.push(look());
    steady.current.took();
    if (!backFor) lastId.current = '';
    snap();
  }
  async function saveBack(i: Item, get: () => Promise<Blob>) {
    setBackFor(null);
    if (!i.card) return readBack(i, get);
    patch(i.key, { saving: true, text: undefined });
    try {
      const card = await api.edit(i.card!.id, { back: (await api.photo(await get())).photo });
      onCard(card); patch(i.key, { card, saving: false });
    } catch (e) { patch(i.key, { text: (e as Error).message, saving: false }); }
  }
  /** The back usually has the number and year, so read both sides together. */
  async function readBack(i: Item, get: () => Promise<Blob>) {
    patch(i.key, { state: 'busy' });
    try {
      const r = await api.scan(await get(), '', i.photo), m = r.matches[0];
      if (!m) return patch(i.key, { state: i.state, hint: 'That photo could not be read. Try once more without glare.' });
      await settle(i.key, m, r.photo, false, r.messages[0], r.back);
    } catch (e) { patch(i.key, { state: i.state, hint: (e as Error).message }); } finally { onUsed(); }
  }
  useEffect(() => {
    if (cam !== 'on' || !auto) return;
    const t = setInterval(() => {
      if (live.current.backFor || flying.current > 1 || document.hidden || document.querySelector('dialog[open]') || !video.current?.videoWidth) return;
      if (steady.current.push(look())) snap();
    }, 200);
    return () => clearInterval(t);
  }, [cam, auto]);

  async function scan(jpeg: Blob, fromCamera: boolean) {
    const key = nextKey++;
    flying.current++;
    setItems((l) => [{ key, state: 'busy' as const }, ...l].slice(0, 60));
    try {
      const r = await api.scan(jpeg, reader ? '' : live.current.segment);
      if (!r.matches.length) {
        // An empty table isn't worth a line when the camera is running by itself.
        if (!r.found && fromCamera && live.current.auto) return setItems((l) => l.filter((i) => i.key !== key));
        return patch(key, { state: 'none', photo: r.photo, hint: r.messages[0], text: r.found ? 'Card not recognized' : 'No card in that photo' });
      }
      const keys = [key, ...r.matches.slice(1).map(() => nextKey++)];
      setItems((l) => l.flatMap((i) => (i.key === key ? keys.map((k) => ({ key: k, state: 'busy' as const })) : [i])));
      if (reader && keys.length === 1) patch(key, { alone: true });
      for (const [n, m] of r.matches.entries()) await settle(keys[n], m, r.photo, fromCamera && r.matches.length === 1, r.messages[0]);
    } catch (e) { patch(key, { state: 'error', text: (e as Error).message }); } finally { flying.current--; onUsed(); }
  }
  /** Sure of the card: add it. Not sure: ask. */
  async function settle(key: number, m: Match, photo: string, single: boolean, hint?: string, back?: string) {
    if (m.confidence === 'None') {
      const seen = m.read?.player ? [m.read.player, cardTitle(m.read)].filter(Boolean).join(', ') : m.card?.set ? cardTitle(m.card) : '';
      return patch(key, { state: 'none', photo, back, match: m, hint, text: seen ? `Looks like ${seen}` : 'Card not recognized' });
    }
    if (m.confidence !== 'High') return patch(key, { state: 'choose', photo, back, match: m, hint });
    if (single && live.current.auto && m.card!.csId === lastId.current) return patch(key, { state: 'same', photo, match: m });
    if (single) lastId.current = m.card!.csId!;
    await add(key, m, m.card!, photo, back);
  }
  async function add(key: number, m: Match, card: Partial<CardData>, photo?: string, back?: string) {
    const sure = m.parallels.length === 1 && m.parallels[0].confidence === 'High';
    const ask = m.parallels.length > 0 && !sure;
    try {
      const r = await api.add({ ...card, photo, back, ...(sure ? versionOf(m.parallels[0]) : {}), review: ask }, true);
      onCard(r.card);
      patch(key, { state: ask ? 'version' : 'added', card: r.card, merged: r.merged, match: m, photo });
      if (!ask) price(key, r.card);
    } catch (e) { patch(key, { state: 'error', text: (e as Error).message }); }
  }
  async function price(key: number, c: Card) {
    if (!live.current.prices || !c.csId || c.valueAt) return;
    try {
      const p = await api.price(c);
      if (p.value === null) return;
      const card = await api.edit(c.id, priced(p));
      onCard(card); patch(key, { card });
    } catch { /* the card is saved; its price can be fetched later */ } finally { onUsed(); }
  }
  async function pickVersion(i: Item, p: Parallel | null) {
    try {
      const card = await api.edit(i.card!.id, { ...(p ? { ...versionOf(p), ...(p.numberedTo && i.card!.serial.endsWith(`/${p.numberedTo}`) ? { serial: i.card!.serial } : {}) } : { parallel: '', parallelId: '' }), review: false });
      onCard(card); patch(i.key, { state: 'added', card, text: undefined }); price(i.key, card);
    } catch (e) { patch(i.key, { text: (e as Error).message }); }
  }
  async function undo(i: Item) {
    if (backFor?.key === i.key) setBackFor(null);
    try {
      if (i.merged) onCard(await api.edit(i.card!.id, { qty: Math.max(1, i.card!.qty - 1) }));
      else { await api.remove(i.card!.id); onGone(i.card!.id); }
      if (i.match?.card?.csId === lastId.current) lastId.current = '';
      patch(i.key, { state: 'undone' });
    } catch (e) { patch(i.key, { text: (e as Error).message }); }
  }
  async function files(list: FileList | null) {
    if (backFor) { const f = list?.[0]; if (f) await saveBack(backFor, () => shrink(f)); return; }
    for (const f of [...(list ?? [])].slice(0, 30)) {
      try { await scan(await shrink(f), false); } catch (e) { setItems((l) => [{ key: nextKey++, state: 'error', text: (e as Error).message }, ...l]); }
    }
  }
  const scanBack = (i: Item) => i.alone && i.photo && !i.back && <button aria-pressed={backFor?.key === i.key} onClick={() => { setBackFor(i); if (cam !== 'on') file.current!.click(); }}>Scan the back</button>;
  const change = <T,>(k: string, set: (v: T) => void) => (v: T) => { set(v); setPref(k, v); };

  return (
    <div className="scan">
      <div className={`view ${cam}`}>
        <video ref={video} playsInline muted />
        {left !== null && <p className={`left${low ? ' few' : ''}`}>{left.toLocaleString()} {left === 1 ? 'lookup' : 'lookups'} left</p>}
        {cam === 'on' && <><div className="guide" ref={frame}><i /><i /><i /><i /></div>{flash > 0 && <div className="flash" key={flash} />}<p className="tip">{backFor ? `Turn ${backFor.card?.player || 'the card'} over, then tap the button.` : auto ? 'Hold a card in the frame. It scans by itself.' : 'Line up a card, then tap the button.'}</p></>}
        {cam === 'starting' && <p className="msg">Starting the camera…</p>}
        {cam === 'off' && <div className="msg"><h2>{keySet ? 'Camera not available' : 'Scanning is not set up yet'}</h2><p>{keySet ? (window.isSecureContext ? 'Allow camera access for this site in your browser settings, or use photos instead.' : 'The live camera needs a secure https address. Photos still work here.') : 'Add your CardSight API key on the server, then restart it.'}</p></div>}
      </div>
      <div className="deck">
        <div className="ctl">
          {backFor ? <button onClick={() => setBackFor(null)}>Cancel</button> : reader ? <span /> : <select aria-label="Sport" value={segment} onChange={(e) => change('segment', setSegment)(e.target.value)}>{SEGMENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>}
          {cam === 'on' && <button className="shutter" aria-label={backFor ? 'Take back photo' : 'Scan now'} onClick={shutter} />}
          <button onClick={() => file.current!.click()} disabled={!keySet}>Photos</button>
          <input ref={file} type="file" accept="image/*" multiple={!backFor} hidden onChange={(e) => { const l = e.target.files; files(l).finally(() => { if (file.current) file.current.value = ''; }); }} />
        </div>
        <div className="ctl two">
          <label className="tog"><input type="checkbox" checked={auto} onChange={(e) => change('auto', setAuto)(e.target.checked)} />Scan by itself</label>
          <label className="tog"><input type="checkbox" checked={prices} onChange={(e) => change('prices', setPrices)(e.target.checked)} />Look up prices</label>
        </div>
        <ol className="items" aria-live="polite">
          {items.map((i) => {
            const c = i.card ?? i.match?.card;
            return (
              <li key={i.key} className={i.state}>
                {i.photo ? <img src={photoUrl(i.photo)} alt="" /> : <span className="ph" />}
                <div>
                  {i.state === 'busy' && <b>Reading card…</b>}
                  {i.state === 'error' && <b>{i.text}</b>}
                  {i.state === 'none' && <><b>{i.text}</b><small className="basis">{i.hint || (i.match?.read?.player ? 'No match in CardSight. Scan the back to check, or add it yourself.' : reader ? 'No name could be read. Try once more without glare.' : 'Try once more without glare. If it still fails, CardSight may not know this set yet.')}</small><div className="btns">{scanBack(i)}<button onClick={() => onType({ ...(i.match?.read ?? i.match?.card), photo: i.photo, back: i.back }, i.key)}>{i.match?.read?.player ? 'Add it myself' : 'Manual Search'}</button></div></>}
                  {i.state === 'undone' && <b>Removed {c?.player}</b>}
                  {['added', 'version', 'same'].includes(i.state) && c && <><b>{c.player}</b><small>{[cardTitle(c), c.parallel, c.gradeCo && `${c.gradeCo} ${c.grade}`].filter(Boolean).join(' · ')}</small></>}
                  {i.state === 'added' && <small className="yes">{i.merged ? `You now have ${i.card!.qty}` : 'Added'}{i.card!.value !== null && ` · about ${money(i.card!.value)}`}</small>}
                  {i.state === 'added' && i.card!.valueNote && <small className="basis">Based on {i.card!.valueNote}</small>}
                  {i.state === 'same' && <div className="btns"><small>Same card again?</small><button onClick={() => add(i.key, i.match!, i.match!.card!, i.photo)}>Add another copy</button></div>}
                  {i.state === 'version' && <div className="btns"><small>Added. Which version is it?</small>{i.match!.parallels.slice(0, 6).map((p) => <button key={p.id} onClick={() => pickVersion(i, p)}>{p.name}{p.numberedTo ? ` /${p.numberedTo}` : ''}</button>)}<button onClick={() => pickVersion(i, null)}>Base</button></div>}
                  {['added', 'version'].includes(i.state) && <><div className="btns"><button className="bk" disabled={i.saving} aria-pressed={backFor?.key === i.key} onClick={() => { setBackFor(i); if (cam !== 'on') file.current!.click(); }}>{i.card!.back && <img src={photoUrl(i.card!.back)} alt="" />}{i.saving ? 'Saving back…' : i.card!.back ? 'Change back photo' : 'Add back photo'}</button></div>{i.text && <small className="err">{i.text}</small>}</>}
                  {i.state === 'choose' && <><b>Which card is it?</b><div className="btns">{[i.match!.card!, ...i.match!.options].slice(0, 5).map((o, n) => <button key={n} onClick={() => add(i.key, n ? { ...i.match!, parallels: [] } : i.match!, o, i.photo, i.back)}>{o.player}<small>{cardTitle(o)}</small></button>)}{scanBack(i)}<button onClick={() => onType({ ...i.match!.read, photo: i.photo, back: i.back }, i.key)}>None of these</button></div>{i.hint && <small className="err">{i.hint}</small>}</>}
                </div>
                {['added', 'version'].includes(i.state) && <button className="undo" onClick={() => undo(i)}>Undo</button>}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
export const versionOf = (p: Parallel) => ({ parallel: p.name, parallelId: p.id, ...(p.numberedTo ? { serial: `/${p.numberedTo}` } : {}) });
