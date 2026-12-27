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
  search(q: string, segment: string, opts?: { year?: string; take?: number }): Promise<Partial<CardData>[]>;
  parallels(cardId: string): Promise<Parallel[]>;
  price(card: Partial<CardData>): Promise<Price>;
  sets(year: string, manufacturer: string): Promise<any[]>;
  /** Sets matching a search, and whether each can be scanned. One lookup; the scan checks are free. */
  canScan(q: string): Promise<{ name: string; ok: boolean }[]>;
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
  /** Sport names by CardSight's id, asked for once. A card without its sport is better than no card. */
  let sports: Promise<Map<string, string>> | null = null;
  async function sportName(segmentId: unknown): Promise<string> {
    if (!segmentId) return '';
    sports ??= call('/catalog/segments', { take: '100' }).then((r) => new Map((r.segments ?? []).map((s: any) => [str(s.id), str(s.name)])));
    try { return (await sports).get(str(segmentId)) ?? ''; } catch { sports = null; return ''; }
  }
  return {
    async identify(jpeg, segment) {
      const look = async (seg: string) => {
        const form = new FormData();
        form.append('image', new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }), 'card.jpg');
        const r = await call(`/identify/card${seg ? `/${id(seg)}` : ''}`, {}, { method: 'POST', body: form });
        const matches: Match[] = [];
        for (const d of (r.detections ?? []) as any[]) matches.push(toMatch(d, seg || (await sportName(d.card?.segmentId))));
        const known = matches.some((m) => m.confidence !== 'None');
        const found = Number(r.detectedCount ?? matches.length), messages: string[] = (r.messages ?? []).map((m: any) => str(m.message)).filter(Boolean);
        if (found && !known) console.log(`Not recognized: ${seg || 'any sport'}, ${found} card(s) seen, set ${matches.map((m) => [m.card?.year, m.card?.set].filter(Boolean).join(' ')).filter(Boolean).join(', ') || 'unknown'}, request ${str(r.requestId)}${messages.length ? `, "${messages.join(' ')}"` : ''}`);
        return { matches, found, messages, known };
      };
      const first = await look(segment);
      // Choosing one sport hides every card from the others, so look again across all of them.
      const second = segment && first.found && !first.known ? await look('').catch(() => null) : null;
      const { known: _, ...best } = second?.known ? second : first;
      return best;
    },
    async search(q, segment, { year = '', take = 20 } = {}) {
      const r = await call('/catalog/search', { q, type: 'card', take: String(take), segment, year });
      return (r.results ?? []).map((c: any) => ({ ...toCard({ id: c.id, name: c.name, year: c.year, manufacturer: c.manufacturerName, releaseName: c.releaseName, setName: c.setName, number: c.cardNumber }, ''), sport: str(c.segmentName) }));
    },
    async parallels(cardId) {
      const r = await call(`/catalog/cards/${id(cardId)}`);
      return (r.parallels ?? []).filter((p: any) => !p.isPartial || (p.cards ?? []).includes(cardId)).map(toParallel);
    },
    async price(c) {
      const only = { parallel_id: c.parallelId || 'null', grade_id: c.gradeCo ? '' : 'null' };
      // Each step is another lookup, so stop as soon as there's something to go on.
      if (c.csId) {
        const all = await call(`/pricing/${id(c.csId!)}`, { ...only, listing_type: 'both', period: 'all', limit: '500' });
        const first = estimate(recordsFor(all, c.gradeCo, c.grade).map((r) => toListing(r)));
        if (first.value !== null) return first;
      }
      const titles = await call('/pricing/search', { q: titleQuery(c), listing_type: 'both', period: 'all', limit: '200' });
      const second = estimate((titles.results ?? []).filter((r: any) => sameCard(r, c)).map((r: any) => toListing(r)));
      if (second.value !== null) return { ...second, basis: second.basis === 'sales' ? 'rough' : second.basis, note: `${second.note}, matched by title` };
      // A typed-in card has no id to look up what's for sale.
      if (!c.csId) return second;
      const now = await call(`/marketplace/${id(c.csId!)}`, { ...only, listing_type: 'fixed', limit: '50' });
      return estimate(recordsFor(now, c.gradeCo, c.grade).filter((r) => r.listing_type === 'fixed').map((r) => toListing(r, true)));
    },
    async canScan(q) {
      const r = await call('/catalog/search', { q, type: 'set', take: '15' }), out: { name: string; ok: boolean }[] = [];
      // The free plan allows four requests a second.
      for (const s of r.results ?? []) { await new Promise((ok) => setTimeout(ok, 300)); out.push({ name: [s.year, setName(s.releaseName, s.setName ?? s.name), s.segmentName && `(${s.segmentName})`].filter(Boolean).join(' '), ok: !!(await call(`/identify/check/set/${id(s.id)}`)).is_identifiable }); }
      return out;
    },
    async sets(year, manufacturer) {
      return (await call('/catalog/sets', { year, manufacturer, take: '100' })).sets ?? [];
    },
  };
}
