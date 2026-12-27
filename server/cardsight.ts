/**
 * The CardSight AI API: identifying cards from photos, catalog search, and prices.
 *
 * CardSight's terms don't allow copying its catalog into a database of our own, so
 * nothing here pages through card lists. Only the cards a person owns are saved.
 */
import type { CardData, Match, Parallel, Price } from '../shared/types.ts';
import { estimate, sameCard, titleQuery, toListing } from './pricing.ts';

export class CardSightError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export interface CardSight {
  identify(jpeg: Buffer, segment: string): Promise<{ matches: Match[]; found: number; messages: string[] }>;
  search(q: string, segment: string): Promise<Partial<CardData>[]>;
  parallels(cardId: string): Promise<Parallel[]>;
  /** From the card's own history: one lookup. `wide` is for when that's empty: other listings, up to two. */
  price(card: Partial<CardData>, wide?: boolean): Promise<Price>;
  /** Prices up to 100 cards with one or two lookups in all. Null where CardSight had no answer. */
  prices(cards: Partial<CardData>[]): Promise<(Price | null)[]>;
  sets(year: string, manufacturer: string): Promise<any[]>;
  /** Calls CardSight has counted this month, across every key on the account. */
  usage(): Promise<number>;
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

/** The part of a pricing or marketplace answer that's about this grade (or ungraded copies). */
export function recordsFor(r: any, gradeCo = '', grade = ''): any[] {
  const norm = (v: unknown) => str(v).toLowerCase().trim();
  const group = gradeCo ? (r.graded ?? []).find((g: any) => norm(g.company_name) === norm(gradeCo))?.grades?.find((x: any) => norm(x.grade_value) === norm(grade.split(' ')[0])) : r.raw;
  return group?.records ?? [];
}
/** Is this listing the same version (parallel) as the card? */
const sameVersion = (r: any, c: Partial<CardData>) =>
  c.parallelId ? r.parallel_id === c.parallelId : c.parallel ? str(r.parallel_name).toLowerCase() === c.parallel.toLowerCase() : !r.parallel_id;

export function cardSight(apiKey: string, onCall: () => void = () => {}, fetcher: typeof fetch = fetch): CardSight {
  async function call(path: string, query: Record<string, string> = {}, init: RequestInit = {}, counted = true) {
    if (counted) onCall();
    const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== ''));
    let res: Response;
    try {
      res = await fetcher(`https://api.cardsight.ai/v1${path}${q.size ? `?${q}` : ''}`, { ...init, headers: { ...init.headers, 'X-API-Key': apiKey }, signal: AbortSignal.timeout(30_000) });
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
  const price: CardSight['price'] = async (c, wide = false) => {
    const only = { parallel_id: c.parallelId || 'null', grade_id: c.gradeCo ? '' : 'null' };
    if (!wide) {
      const all = await call(`/pricing/${id(c.csId!)}`, { ...only, listing_type: 'both', period: 'all', limit: '500' });
      return estimate(recordsFor(all, c.gradeCo, c.grade).map((r) => toListing(r)));
    }
    const titles = await call('/pricing/search', { q: titleQuery(c), listing_type: 'both', period: 'all', limit: '200' });
    const second = estimate((titles.results ?? []).filter((r: any) => sameCard(r, c)).map((r: any) => toListing(r)));
    if (second.value !== null) return { ...second, basis: second.basis === 'sales' ? 'rough' : second.basis, note: `${second.note}, matched by title` };
    const now = await call(`/marketplace/${id(c.csId!)}`, { ...only, listing_type: 'fixed', limit: '50' });
    return estimate(recordsFor(now, c.gradeCo, c.grade).filter((r) => r.listing_type === 'fixed').map((r) => toListing(r, true)));
  };
  return {
    price,
    async prices(cards) {
      const out: (Price | null)[] = cards.map(() => null);
      // Plain cards share a filter, which leaves all 50 listings per card for the version we want.
      const plain = (c: Partial<CardData>) => !c.parallelId && !c.parallel && !c.gradeCo;
      for (const group of [true, false]) {
        const at = cards.flatMap((c, i) => (c.csId && plain(c) === group ? [i] : []));
        const ids = [...new Set(at.map((i) => cards[i].csId!))];
        if (at.length === 1) { out[at[0]] = await price(cards[at[0]]).catch((e) => { if (e.status === 404) return null; throw e; }); continue; }
        if (!ids.length) continue;
        const r = await call('/pricing/', {}, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ card_ids: ids, listing_type: 'both', period: 'all', limit: 50, ...(group ? { parallel_id: null, grade_id: null } : {}) }) });
        const found = new Map((r.results ?? []).filter((x: any) => x.success && x.data).map((x: any) => [x.card_id, x.data]));
        for (const i of at) {
          const c = cards[i], data = found.get(c.csId!);
          if (data) out[i] = estimate(recordsFor(data, c.gradeCo, c.grade).filter((x) => sameVersion(x, c)).map((x) => toListing(x)));
        }
      }
      return out;
    },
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
    async usage() {
      // The answer also holds the API key, so take the number and nothing else.
      const n = Number((await call('/subscription/', {}, {}, false)).calls ?? NaN);
      if (!Number.isFinite(n) || n < 0) throw new CardSightError(502, 'CardSight did not say how much of the plan is used.');
      return n;
    },
    async sets(year, manufacturer) {
      return (await call('/catalog/sets', { year, manufacturer, take: '100' })).sets ?? [];
    },
  };
}
