/**
 * Estimates what a card is worth from whatever evidence exists. Recent auction sales are
 * best, but commons rarely sell alone at auction, so it falls back to older sales and then
 * to what sellers are asking. Every estimate says what it's based on.
 */
import type { CardData, Price } from '../shared/types.ts';

export interface Listing { price: number; date: string | null; title: string; sold: boolean }

const YEAR = 365 * 86_400_000;
const str = (v: unknown) => (v == null ? '' : String(v));
const plain = (s: string) => ` ${s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9/]+/g, ' ').trim()} `;

/** Listings that aren't one genuine copy of the card. */
const JUNK = /\b(lots?|reprints?|rp|digital|custom|proxy|replica|complete set|team set|factory set|uncut|empty|box|pack)\b/;
export const isJunk = (title: string) => JUNK.test(plain(title));

export const toListing = (r: any, active = false): Listing => ({ price: Number(r.price), date: r.date ? str(r.date) : null, title: str(r.title), sold: !active && r.listing_type === 'auction' });

/** The value a share of the way up a sorted list: 0.5 is the middle, 0.25 the cheaper end. */
function at(sorted: number[], share: number) {
  const i = (sorted.length - 1) * share, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}
const asc = (l: Listing[]) => l.map((x) => x.price).sort((a, b) => a - b);
const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

export function estimate(all: Listing[], now = Date.now()): Price {
  const good = all.filter((l) => l.price > 0 && !isJunk(l.title)).sort((a, b) => str(b.date).localeCompare(str(a.date)));
  const fresh = (l: Listing) => !l.date || !(now - Date.parse(l.date) > YEAR);
  const sold = good.filter((l) => l.sold), soldNow = sold.filter(fresh), asks = good.filter((l) => !l.sold && fresh(l));
  const make = (value: number, basis: Price['basis'], note: string, used: Listing[]): Price => {
    const p = asc(used);
    return { value: Math.round(value * 100) / 100, basis, note, low: p[0], high: p[p.length - 1] };
  };
  // Asking prices run high, so use the cheaper end: nobody needs to pay more than that.
  const cheap = asks.length ? at(asc(asks), 0.25) : Infinity;

  if (soldNow.length >= 3) return make(at(asc(soldNow), 0.5), 'sales', `${plural(soldNow.length, 'auction sale')} in the last year`, soldNow);
  if (sold.length >= 3) {
    const used = sold.slice(0, 10);
    return make(Math.min(at(asc(used), 0.5), cheap), 'rough', `the last ${plural(used.length, 'auction sale')}, some over a year old`, used);
  }
  if (sold.length) return make(Math.min(at(asc(sold), 0.5), cheap), 'rough', `only ${plural(sold.length, 'auction sale')}${asks.length ? ` and ${plural(asks.length, 'asking price')}` : ''}`, [...sold, ...asks]);
  if (asks.length) return make(cheap, 'asking', `${plural(asks.length, 'asking price')}, no sales found`, asks);
  return { value: null, basis: 'none', note: 'No sales or listings found', low: null, high: null };
}

/** What to search listing titles for when nothing was matched to the card itself. */
export const titleQuery = (c: Partial<CardData>) =>
  [c.year, c.set?.toLowerCase().includes((c.brand ?? '').toLowerCase()) ? '' : c.brand, c.set, c.player, c.number && `#${c.number}`, c.parallel, c.gradeCo, c.grade].filter(Boolean).join(' ').slice(0, 200);

/** Words that mean a different product or version, unless the card itself has them. */
const OTHER = ['chrome', 'heritage', 'update', 'traded', 'opening day', 'mini', 'opc', 'o pee chee', 'stadium club', 'finest', 'bowman', 'archives', 'refractor', 'foil', 'gold', 'auto', 'autograph', 'autographed', 'signed', 'relic', 'jersey', 'patch', 'sticker', 'insert'];

/** Is this title search result really the card? Strict, because titles are only loosely matched. */
export function sameCard(r: any, c: Partial<CardData>): boolean {
  if (r.matched_card?.id && r.matched_card.id !== c.csId) return false;
  const t = plain(str(r.title)), has = (w: string) => t.includes(plain(w));
  const last = plain(c.player ?? '').trim().split(' ').filter((w) => !['jr', 'sr', 'ii', 'iii'].includes(w)).pop();
  if (!last || !c.year || !c.number || !c.brand || !has(last) || !has(c.year) || !has(c.number) || !has(c.brand)) return false;
  const known = plain([c.brand, c.set, c.parallel, c.team, c.player].join(' '));
  if (OTHER.some((w) => has(w) && !known.includes(plain(w)))) return false;
  // A typed-in card is known only by its words, so the set has to be there too.
  if (!c.csId && c.set && !has(c.set)) return false;
  if (c.parallel ? !has(c.parallel) : !!r.parallel_id) return false;
  const slab = !!r.grade || /\b(psa|bgs|bvg|sgc|cgc|graded)\b/.test(t);
  if (!c.gradeCo) return !slab;
  return has(c.gradeCo) && has((c.grade ?? '').split(' ')[0]);
}
