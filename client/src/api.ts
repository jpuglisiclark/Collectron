import type { Card, CardData, Me, Parallel, Price, ScanResult } from '../../shared/types.ts';

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  // An expired Cloudflare sign-in redirects to another site, which fetch reports as a network error.
  try { res = await fetch(`/api${path}`, init); } catch { throw new Error('No connection. If this keeps happening, reload the page to sign in again.'); }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(res.status === 401 ? 'Reload the page to sign in again.' : body?.error ?? 'Something went wrong');
  if (body === null) throw new Error('Reload the page to sign in again.');
  return body;
}
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const jpeg = (b: Blob): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: b });
const q = (o: Record<string, string>) => new URLSearchParams(o).toString();

export const api = {
  me: () => call<Me>('/me'),
  cards: () => call<Card[]>('/cards'),
  add: (card: Partial<CardData> & { added?: number }, merge = false) => call<{ card: Card; merged: boolean }>('/cards', json('POST', { card, merge })),
  edit: (id: string, card: Partial<CardData>) => call<Card>(`/cards/${id}`, json('PATCH', card)),
  remove: (id: string) => call(`/cards/${id}`, { method: 'DELETE' }),
  /** `front`: the photo this one is the back of. */
  scan: (b: Blob, segment: string, front = '') => call<ScanResult>(`/scan?${q({ segment, front })}`, jpeg(b)),
  photo: (b: Blob) => call<{ photo: string }>('/photos', jpeg(b)),
  search: (text: string, segment: string) => call<Partial<CardData>[]>(`/search?${q({ q: text, segment })}`),
  parallels: (csId: string) => call<Parallel[]>(`/parallels/${encodeURIComponent(csId)}`),
  price: (c: Partial<CardData>) => call<Price>(`/price/${encodeURIComponent(c.csId || '-')}?${q(Object.fromEntries((['parallelId', 'parallel', 'gradeCo', 'grade', 'player', 'year', 'brand', 'set', 'number'] as const).map((k) => [k, c[k] ?? ''])))}`),
};
/** The card fields a looked-up price fills in. */
export const priced = (p: Price) => ({ value: p.value, valueAt: Date.now(), valueNote: p.note });
export const photoUrl = (id?: string) => (id ? `/api/photos/${id}` : '');
export const money = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: n % 1 ? 2 : 0 })}`;

/** Remembered on this device; works without storage too. */
export function pref<T>(key: string, fallback: T): T { try { const v = localStorage.getItem(`cards-${key}`); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } }
export function setPref(key: string, v: unknown) { try { localStorage.setItem(`cards-${key}`, JSON.stringify(v)); } catch { /* private mode */ } }

/** Longest side of the pictures sent and kept. Small print needs the detail. */
export const MAX_SIDE = 2000;

/** A phone photo, turned upright and shrunk to a JPEG. */
export async function shrink(file: Blob): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const im = new Image();
    im.src = url;
    await im.decode();
    const k = Math.min(1, MAX_SIDE / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
    c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height);
    return await toJpeg(c);
  } catch { throw new Error('That photo could not be opened.'); } finally { URL.revokeObjectURL(url); }
}
export const toJpeg = (c: HTMLCanvasElement) => new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('That photo could not be used.'))), 'image/jpeg', 0.88));
