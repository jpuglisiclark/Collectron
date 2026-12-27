/**
 * The CardSight AI API: identifying cards from photos, catalog search, and prices.
 *
 * CardSight's terms don't allow copying its catalog into a database of our own, so
 * nothing here pages through card lists. Only the cards a person owns are saved.
 */
import type { CardData, Match, Parallel, Price } from '../shared/types.ts';

export class CardSightError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export interface CardSight {
  identify(jpeg: Buffer, segment: string): Promise<{ matches: Match[]; found: number; messages: string[] }>;
  search(q: string, segment: string): Promise<Partial<CardData>[]>;
  parallels(cardId: string): Promise<Parallel[]>;
  price(cardId: string, parallelId: string, gradeCo: string, grade: string): Promise<Price>;
  sets(year: string, manufacturer: string): Promise<any[]>;
}

const str = (v: unknown) => (v == null ? '' : String(v));
const setName = (release: unknown, set: unknown) => [str(release), /^base( set)?$/i.test(str(set)) ? '' : str(set)].filter(Boolean).join(' - ');

function toCard(c: any, segment: string): Partial<CardData> {
  const attrs: string[] = (c.attributes ?? []).map((a: unknown) => str(a).toLowerCase());
  const has = (...w: string[]) => attrs.some((a) => w.some((x) => a === x || (x.length > 3 && a.includes(x))));
  return {
    csId: str(c.id), player: str(c.name), year: str(c.year), brand: str(c.manufacturer), set: setName(c.releaseName, c.setName), number: str(c.number),
    sport: segment ? segment[0].toUpperCase() + segment.slice(1) : '',
    serial: c.numberedTo ? `/${c.numberedTo}` : '',
    rookie: has('rookie', 'rc'), auto: has('autograph', 'au', 'auto'), relic: has('relic', 'memorabilia', 'mem', 'patch'),
  };
}
const toParallel = (p: any): Parallel => ({ id: str(p.id), name: str(p.name), ...(p.numberedTo ? { numberedTo: Number(p.numberedTo) } : {}), ...(p.confidence ? { confidence: str(p.confidence) } : {}) });

export function toMatch(d: any, segment: string): Match {
  const c = d.card ?? {}, g = d.grading;
  const grading: Partial<CardData> = g ? { gradeCo: str(g.company?.name), grade: [str(g.grade?.value), str(g.qualifier?.code)].filter(Boolean).join(' '), cert: str(g.certNumber) } : {};
  const known = !!c.id;
  const confidence = known && ['High', 'Medium', 'Low'].includes(d.confidence) ? d.confidence : 'None';
  // A set-level match still tells us the year and set, which is a head start on typing it in.
  const card = known || c.setId || g ? { ...toCard(c, segment), ...grading } : null;
  return { confidence, card, options: (c.suggestions ?? []).filter((s: any) => s.id).map((s: any) => ({ ...toCard(s, segment), ...grading })), parallels: (c.parallelSuggestions ?? []).map(toParallel) };
}

export function toPrice(r: any, gradeCo: string, grade: string): Price {
  const norm = (s: string) => s.toLowerCase().trim();
  const group = gradeCo
    ? (r.graded ?? []).find((g: any) => norm(str(g.company_name)) === norm(gradeCo))?.grades?.find((x: any) => norm(str(x.grade_value)) === norm(grade.split(' ')[0]))
    : r.raw;
  const sales = ((group?.records ?? []) as any[]).filter((x) => Number(x.price) > 0).map((x) => ({ price: Number(x.price), date: x.date ? str(x.date) : null, title: str(x.title) }));
  const p = sales.map((s) => s.price).sort((a, b) => a - b), n = p.length;
  const median = n ? Math.round((n % 2 ? p[(n - 1) / 2] : (p[n / 2 - 1] + p[n / 2]) / 2) * 100) / 100 : null;
  return { count: n, median, low: p[0] ?? null, high: p[n - 1] ?? null, sales: sales.sort((a, b) => str(b.date).localeCompare(str(a.date))).slice(0, 5) };
}

export function cardSight(apiKey: string, onCall: () => void = () => {}, fetcher: typeof fetch = fetch): CardSight {
  async function call(path: string, query: Record<string, string> = {}, init: RequestInit = {}) {
    onCall();
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== ''));
    let res: Response;
    try {
      res = await fetcher(`https://api.cardsight.ai/v1${path}${q.size ? `?${q}` : ''}`, { ...init, headers: { 'X-API-Key': apiKey }, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new CardSightError(502, 'CardSight could not be reached. Try again in a moment.');
    }
    if (res.ok) return res.json() as Promise<any>;
    const body = await res.text().catch(() => '');
    console.error(`CardSight ${path.split('?')[0]} answered ${res.status}: ${body.slice(0, 300)}`);
    if (res.status === 401 || res.status === 403) throw new CardSightError(502, 'CardSight refused the API key. Check CARDSIGHT_API_KEY on the server.');
    if (res.status === 429) throw new CardSightError(429, 'CardSight is limiting requests, or this month’s plan is used up. Wait a moment and try again.');
    throw new CardSightError(res.status === 404 ? 404 : 502, res.status === 404 ? 'CardSight has nothing for that card.' : 'CardSight had a problem. Try again.');
  }
  const id = encodeURIComponent;
  return {
    async identify(jpeg, segment) {
      const form = new FormData();
      form.append('image', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), 'card.jpg');
      const r = await call(`/identify/card${segment ? `/${id(segment)}` : ''}`, {}, { method: 'POST', body: form });
      const matches = ((r.detections ?? []) as any[]).map((d) => toMatch(d, segment));
      return { matches, found: Number(r.detectedCount ?? matches.length), messages: (r.messages ?? []).map((m: any) => str(m.message)) };
    },
    async search(q, segment) {
      const r = await call('/catalog/search', { q, type: 'card', take: '20', segment });
      return (r.results ?? []).map((c: any) => ({ ...toCard({ id: c.id, name: c.name, year: c.year, manufacturer: c.manufacturerName, releaseName: c.releaseName, setName: c.setName, number: c.cardNumber }, ''), sport: str(c.segmentName) }));
    },
    async parallels(cardId) {
      const r = await call(`/catalog/cards/${id(cardId)}`);
      return (r.parallels ?? []).filter((p: any) => !p.isPartial || (p.cards ?? []).includes(cardId)).map(toParallel);
    },
    async price(cardId, parallelId, gradeCo, grade) {
      // Auctions only: Buy It Now records are asking prices, not sales.
      const r = await call(`/pricing/${id(cardId)}`, { parallel_id: parallelId || 'null', grade_id: gradeCo ? '' : 'null', listing_type: 'auction', period: '1y', limit: '100' });
      return toPrice(r, gradeCo, grade);
    },
    async sets(year, manufacturer) {
      return (await call('/catalog/sets', { year, manufacturer, take: '100' })).sets ?? [];
    },
  };
}
