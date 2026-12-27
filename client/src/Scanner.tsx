import { useEffect, useRef, useState } from 'react';
import { cardTitle, SEGMENTS, type Card, type CardData, type Match, type Parallel } from '../../shared/types.ts';
import { api, money, photoUrl, pref, priced, setPref, shrink, toJpeg } from './api.ts';
import { grey, Steady } from './steady.ts';

/** One line in the strip of what's been scanned this session. */
interface Item {
  key: number;
  state: 'busy' | 'added' | 'choose' | 'version' | 'none' | 'error' | 'same' | 'undone';
  text?: string;
  photo?: string;
  match?: Match;
  card?: Card;
  merged?: boolean;
}
let nextKey = 1;
interface Props {
  keySet: boolean;
  onCard: (c: Card) => void;
  onGone: (id: string) => void;
  onType: (c: Partial<CardData>) => void;
  onUsed: () => void;
}

export default function Scanner({ keySet, onCard, onGone, onType, onUsed }: Props) {
  const video = useRef<HTMLVideoElement>(null), frame = useRef<HTMLDivElement>(null), file = useRef<HTMLInputElement>(null);
  const [cam, setCam] = useState<'starting' | 'on' | 'off'>('starting');
  const [auto, setAuto] = useState<boolean>(() => pref('auto', true));
  const [prices, setPrices] = useState<boolean>(() => pref('prices', true));
  const [segment, setSegment] = useState<string>(() => pref('segment', 'baseball'));
  const [items, setItems] = useState<Item[]>([]);
  const [flash, setFlash] = useState(0);
  const steady = useRef(new Steady()), flying = useRef(0), lastId = useRef('');
  const live = useRef({ auto, prices, segment }); live.current = { auto, prices, segment };

  const patch = (key: number, p: Partial<Item>) => setItems((l) => l.map((i) => (i.key === key ? { ...i, ...p } : i)));

  useEffect(() => {
    let stream: MediaStream | null = null, gone = false;
    const start = async () => {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
        if (gone) return s.getTracks().forEach((t) => t.stop());
        stream = s;
        video.current!.srcObject = s;
        await video.current!.play();
        if (!gone) setCam('on');
      } catch { if (!gone) setCam('off'); }
    };
    if (keySet && 'mediaDevices' in navigator) start(); else setCam('off');
    // iOS stops the camera when the app is in the background.
    const back = () => { if (document.visibilityState === 'visible' && stream?.getVideoTracks()[0]?.readyState === 'ended') start(); else if (document.visibilityState === 'visible') video.current?.play().catch(() => {}); };
    document.addEventListener('visibilitychange', back);
    return () => { gone = true; document.removeEventListener('visibilitychange', back); stream?.getTracks().forEach((t) => t.stop()); };
  }, [keySet]);

  /** The part of the camera picture inside the guide, plus a margin. */
  function crop() {
    const v = video.current!, b = v.getBoundingClientRect(), g = frame.current!.getBoundingClientRect();
    const k = Math.max(b.width / v.videoWidth, b.height / v.videoHeight), pad = g.width * 0.12;
    const ox = (v.videoWidth * k - b.width) / 2, oy = (v.videoHeight * k - b.height) / 2;
    const x = Math.max(0, (g.left - b.left - pad + ox) / k), y = Math.max(0, (g.top - b.top - pad + oy) / k);
    return { x, y, w: Math.min(v.videoWidth - x, (g.width + pad * 2) / k), h: Math.min(v.videoHeight - y, (g.height + pad * 2) / k) };
  }
  function draw(w: number, h: number, a: { x: number; y: number; w: number; h: number }) {
    const c = document.createElement('canvas'); c.width = Math.round(w); c.height = Math.round(h);
    const g = c.getContext('2d', { willReadFrequently: w < 100 })!;
    g.drawImage(video.current!, a.x, a.y, a.w, a.h, 0, 0, c.width, c.height);
    return { c, g };
  }
  async function snap() {
    if (!video.current?.videoWidth) return;
    const a = crop(), k = Math.min(1, 1600 / a.h);
    setFlash((n) => n + 1);
    scan(await toJpeg(draw(a.w * k, a.h * k, a).c), true);
  }
  useEffect(() => {
    if (cam !== 'on' || !auto) return;
    const t = setInterval(() => {
      if (flying.current > 1 || document.hidden || document.querySelector('dialog[open]') || !video.current?.videoWidth) return;
      const { g, c } = draw(32, 44, crop());
      if (steady.current.push(grey(g.getImageData(0, 0, c.width, c.height).data))) snap();
    }, 200);
    return () => clearInterval(t);
  }, [cam, auto]);

  async function scan(jpeg: Blob, fromCamera: boolean) {
    const key = nextKey++;
    flying.current++;
    setItems((l) => [{ key, state: 'busy' as const }, ...l].slice(0, 60));
    try {
      const r = await api.scan(jpeg, live.current.segment);
      if (!r.matches.length) {
        // An empty table isn't worth a line when the camera is running by itself.
        if (!r.found && fromCamera && live.current.auto) return setItems((l) => l.filter((i) => i.key !== key));
        return patch(key, { state: 'none', photo: r.photo, text: r.found ? 'Card not recognized' : 'No card in that photo' });
      }
      const keys = [key, ...r.matches.slice(1).map(() => nextKey++)];
      setItems((l) => l.flatMap((i) => (i.key === key ? keys.map((k) => ({ key: k, state: 'busy' as const })) : [i])));
      for (const [n, m] of r.matches.entries()) await settle(keys[n], m, r.photo, fromCamera && r.matches.length === 1);
    } catch (e) { patch(key, { state: 'error', text: (e as Error).message }); } finally { flying.current--; onUsed(); }
  }
  /** Sure of the card: add it. Not sure: ask. */
  async function settle(key: number, m: Match, photo: string, single: boolean) {
    if (m.confidence === 'None') return patch(key, { state: 'none', photo, match: m, text: m.card?.set ? `Looks like ${cardTitle(m.card)}` : 'Card not recognized' });
    if (m.confidence !== 'High') return patch(key, { state: 'choose', photo, match: m });
    if (single && live.current.auto && m.card!.csId === lastId.current) return patch(key, { state: 'same', photo, match: m });
    if (single) lastId.current = m.card!.csId!;
    await add(key, m, m.card!, photo);
  }
  async function add(key: number, m: Match, card: Partial<CardData>, photo?: string) {
    const sure = m.parallels.length === 1 && m.parallels[0].confidence === 'High';
    const ask = m.parallels.length > 0 && !sure;
    try {
      const r = await api.add({ ...card, photo, ...(sure ? versionOf(m.parallels[0]) : {}), review: ask }, true);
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
      const card = await api.edit(i.card!.id, { ...(p ? versionOf(p) : { parallel: '', parallelId: '' }), review: false });
      onCard(card); patch(i.key, { state: 'added', card }); price(i.key, card);
    } catch (e) { patch(i.key, { text: (e as Error).message }); }
  }
  async function undo(i: Item) {
    try {
      if (i.merged) onCard(await api.edit(i.card!.id, { qty: Math.max(1, i.card!.qty - 1) }));
      else { await api.remove(i.card!.id); onGone(i.card!.id); }
      if (i.match?.card?.csId === lastId.current) lastId.current = '';
      patch(i.key, { state: 'undone' });
    } catch (e) { patch(i.key, { text: (e as Error).message }); }
  }
  async function files(list: FileList | null) {
    for (const f of [...(list ?? [])].slice(0, 30)) {
      try { await scan(await shrink(f), false); } catch (e) { setItems((l) => [{ key: nextKey++, state: 'error', text: (e as Error).message }, ...l]); }
    }
  }
  const change = <T,>(k: string, set: (v: T) => void) => (v: T) => { set(v); setPref(k, v); };

  return (
    <div className="scan">
      <div className={`view ${cam}`}>
        <video ref={video} playsInline muted />
        {cam === 'on' && <><div className="guide" ref={frame}><i /><i /><i /><i /></div>{flash > 0 && <div className="flash" key={flash} />}<p className="tip">{auto ? 'Hold a card in the frame. It scans by itself.' : 'Line up a card, then tap the button.'}</p></>}
        {cam === 'starting' && <p className="msg">Starting the camera…</p>}
        {cam === 'off' && <div className="msg"><h2>{keySet ? 'Camera not available' : 'Scanning is not set up yet'}</h2><p>{keySet ? (window.isSecureContext ? 'Allow camera access for this site in your browser settings, or use photos instead.' : 'The live camera needs a secure https address. Photos still work here.') : 'Add your CardSight API key on the server, then restart it.'}</p></div>}
      </div>
      <div className="deck">
        <div className="ctl">
          <select aria-label="Sport" value={segment} onChange={(e) => change('segment', setSegment)(e.target.value)}>{SEGMENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {cam === 'on' && <button className="shutter" aria-label="Scan now" onClick={() => { steady.current.took(); lastId.current = ''; snap(); }} />}
          <button onClick={() => file.current!.click()} disabled={!keySet}>Photos</button>
          <input ref={file} type="file" accept="image/*" multiple hidden onChange={(e) => { const l = e.target.files; files(l).finally(() => { if (file.current) file.current.value = ''; }); }} />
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
                  {i.state === 'none' && <><b>{i.text}</b><div className="btns"><button onClick={() => onType({ ...i.match?.card, photo: i.photo })}>Manual Search</button></div></>}
                  {i.state === 'undone' && <b>Removed {c?.player}</b>}
                  {['added', 'version', 'same'].includes(i.state) && c && <><b>{c.player}</b><small>{[cardTitle(c), c.parallel, c.gradeCo && `${c.gradeCo} ${c.grade}`].filter(Boolean).join(' · ')}</small></>}
                  {i.state === 'added' && <small className="yes">{i.merged ? `You now have ${i.card!.qty}` : 'Added'}{i.card!.value !== null && ` · about ${money(i.card!.value)}`}</small>}
                  {i.state === 'added' && i.card!.valueNote && <small className="basis">Based on {i.card!.valueNote}</small>}
                  {i.state === 'same' && <div className="btns"><small>Same card again?</small><button onClick={() => add(i.key, i.match!, i.match!.card!, i.photo)}>Add another copy</button></div>}
                  {i.state === 'version' && <div className="btns"><small>Added. Which version is it?</small>{i.match!.parallels.slice(0, 6).map((p) => <button key={p.id} onClick={() => pickVersion(i, p)}>{p.name}{p.numberedTo ? ` /${p.numberedTo}` : ''}</button>)}<button onClick={() => pickVersion(i, null)}>Base</button></div>}
                  {i.state === 'choose' && <><b>Which card is it?</b><div className="btns">{[i.match!.card!, ...i.match!.options].slice(0, 5).map((o, n) => <button key={n} onClick={() => add(i.key, n ? { ...i.match!, parallels: [] } : i.match!, o, i.photo)}>{o.player}<small>{cardTitle(o)}</small></button>)}<button onClick={() => onType({ photo: i.photo })}>None of these</button></div></>}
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
