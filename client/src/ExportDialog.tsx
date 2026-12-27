import { useEffect, useRef, useState } from 'react';
import { localDay, toCsv, toXlsx } from '../../shared/export.ts';
import type { Card } from '../../shared/types.ts';
import { api } from './api.ts';

function download(name: string, data: BlobPart, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
export default function ExportDialog({ all, shown, onCard, onClose }: { all: Card[]; shown: Card[]; onCard: (c: Card) => void; onClose: () => void }) {
  const dlg = useRef<HTMLDialogElement>(null), file = useRef<HTMLInputElement>(null);
  const [only, setOnly] = useState(false), [msg, setMsg] = useState('');
  useEffect(() => { dlg.current!.showModal(); }, []);
  const list = only ? shown : all, name = `sports-cards-${localDay(Date.now())}`;
  const save = (kind: 'xlsx' | 'csv' | 'json') => {
    if (kind === 'xlsx') download(`${name}.xlsx`, toXlsx(list) as BlobPart, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    if (kind === 'csv') download(`${name}.csv`, toCsv(list), 'text/csv');
    if (kind === 'json') download(`${name}.json`, JSON.stringify({ exported: localDay(Date.now()), cards: list.map(({ id, photo, back, review, ...c }) => c) }, null, 2), 'application/json');
    setMsg(`${list.length} cards exported.`);
  };
  async function load(f: File) {
    let n = 0;
    try {
      const cards = JSON.parse(await f.text())?.cards;
      if (!Array.isArray(cards)) throw new Error('That is not a card collection file.');
      for (const c of cards) { onCard((await api.add({ ...c, photo: '', back: '', review: false })).card); setMsg(`Added ${++n} of ${cards.length}…`); }
      setMsg(`${n} cards added.`);
    } catch (e) { setMsg(`${e instanceof SyntaxError ? 'That file could not be read.' : (e as Error).message}${n ? ` ${n} cards were added first.` : ''}`); }
  }
  return (
    <dialog ref={dlg} className="sheet low" onCancel={(e) => { e.preventDefault(); onClose(); }} aria-labelledby="exT">
      <div className="dh"><h2 id="exT">{all.length ? 'Export collection' : 'Import a collection'}</h2><button onClick={onClose}>Close</button></div>
      <div className="db opts">
        {shown.length > 0 && shown.length < all.length && <label className="tog"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />Only the {shown.length} cards showing now</label>}
        {all.length > 0 && <><button onClick={() => save('xlsx')}>Excel workbook<small>Best for Excel, Numbers and Google Sheets</small></button>
        <button onClick={() => save('csv')}>CSV file<small>For other collection apps and marketplaces</small></button>
        <button onClick={() => save('json')}>JSON file<small>Can be loaded back in here. Without photos.</small></button></>}
        <button onClick={() => file.current!.click()}>Import a JSON file<small>From Collectron or the earlier Claude page</small></button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) load(f); }} />
        <p role="status">{msg}</p>
      </div>
    </dialog>
  );
}
