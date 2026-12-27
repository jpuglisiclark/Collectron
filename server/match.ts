/** Finding the catalog card that fits what was read off a photo. */
import type { CardSight } from './cardsight.ts';
import type { CardRead } from './reader.ts';
import type { CardData, Match, Parallel } from '../shared/types.ts';

const plain = (s = '') => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[.'’]/g, '');
/** Words that say nothing about which product it is. */
const NOISE = new Set(['the', 'and', 'base', 'set', 'series', 'one', 'two', '1', '2', 'baseball', 'basketball', 'football', 'hockey', 'soccer', 'card', 'cards', 'mlb', 'nba', 'nfl', 'nhl']);
const words = (s?: string) => new Set(plain(s).split(/[^a-z0-9]+/).filter((w) => w && !NOISE.has(w)));
const within = (a: Set<string>, b: Set<string>) => [...a].every((w) => b.has(w));
const same = (a: Set<string>, b: Set<string>) => a.size === b.size && within(a, b);
const numberOf = (s?: string) => plain(s).replace(/[^a-z0-9]/g, '').replace(/^0+(?=.)/, '');
const start = (y?: string) => (y ?? '').slice(0, 4);

/** What was read, as card details. */
export const readCard = (r: CardRead): Partial<CardData> => ({
  player: r.player, team: r.team, sport: r.sport, year: r.year, brand: r.brand, set: [r.set, r.insert].filter(Boolean).join(' - '), number: r.number.replace(/^(no\.?\s*|#\s*)/i, ''), parallel: r.parallel, serial: r.serial,
  rookie: r.rookie, auto: r.auto, relic: r.relic, gradeCo: r.gradeCo, grade: r.grade, cert: r.cert,
});

/** Sorts the likely cards, best first. `sure` only when one card fits everything that was read. */
export function rank(r: CardRead, found: Partial<CardData>[]): { cards: Partial<CardData>[]; sure: boolean } {
  const names = plain(r.player).split('/').map((n) => words(n)), product = words(r.set || r.brand), insert = words(r.insert), num = numberOf(r.number);
  const fits = found.flatMap((c) => {
    const theirs = words(c.player);
    if (!names.some((n) => n.size && (within(n, theirs) || within(theirs, n)) && theirs.size)) return [];
    const yearOk = !!r.year && start(r.year) === start(c.year);
    if (r.yearPrinted && r.year && !yearOk) return [];
    const [release, ...rest] = (c.set ?? '').split(' - '), rel = words(release), ins = words(rest.join(' '));
    const all = new Set([...rel, ...ins, ...words(c.brand)]);
    const exact = same(product, rel) && same(insert, ins), near = product.size > 0 && within(product, all) && within(insert, all), numOk = !!num && num === numberOf(c.number);
    return exact || near || numOk ? [{ c, exact, near, numOk, yearOk }] : [];
  });
  // Once something fits well, looser fits only get in the way.
  const best = [fits.filter((f) => f.exact && f.numOk), fits.filter((f) => f.near && f.numOk), fits.filter((f) => f.exact), fits].find((l) => l.length) ?? [];
  best.sort((a, b) => Number(b.yearOk) - Number(a.yearOk) || Number(b.numOk) - Number(a.numOk));
  const top = best[0], only = best.filter((f) => f.yearOk).length === 1;
  return { cards: best.slice(0, 5).map((f) => f.c), sure: !!top && only && top.exact && top.yearOk && (num ? top.numOk : r.yearPrinted) };
}

export async function matchRead(r: CardRead, cs: CardSight): Promise<Match> {
  const read = readCard(r), none: Match = { confidence: 'None', card: null, options: [], parallels: [], read };
  if (!r.player) return none;
  const name = r.player.split('/')[0].trim(), product = `${r.set || r.brand} ${r.insert}`.replace(/\b(series|one|two|[12])\b/gi, ' ');
  // Card numbers stay out of the search: CardSight finds nothing with one in it.
  const wide = `${name} ${product}`.replace(/\s+/g, ' ').trim();
  // A guessed year could hide the right card, so an insert's name is searched on its own.
  const tries: [string, string][] = [[wide, r.yearPrinted || !r.insert ? r.year : ''], [wide, '']];
  if (r.number && r.year) tries.push([name, r.year]);
  const done = new Set<string>();
  for (const [q, year] of tries) {
    if (done.has(`${q}|${year}`)) continue;
    done.add(`${q}|${year}`);
    const { cards, sure } = rank(r, await cs.search(q, '', { year, take: 100 }));
    if (!cards.length) continue;
    // The catalog says which card it is; the photo says what's special about this copy.
    const mine = { team: r.team, serial: r.serial, rookie: r.rookie, auto: r.auto, relic: r.relic, gradeCo: r.gradeCo, grade: r.grade, cert: r.cert };
    const [card, ...options] = cards.map((c) => ({ ...c, ...mine, sport: c.sport || r.sport }));
    return { confidence: sure ? 'High' : 'Medium', card, options, read, parallels: r.parallel || r.serial ? await versions(r, card.csId!, cs) : [] };
  }
  return none;
}

/** The card's known versions, likeliest first. Only asked for when the photo shows it isn't the ordinary one. */
async function versions(r: CardRead, csId: string, cs: CardSight): Promise<Parallel[]> {
  const look = words(r.parallel), run = Number(r.serial.split('/')[1]) || 0;
  const score = (p: Parallel) => (run && p.numberedTo === run ? 2 : 0) + ([...words(p.name)].some((w) => look.has(w)) ? 1 : 0) + (look.size && same(look, words(p.name)) ? 1 : 0);
  // The card itself is already known, so don't lose it over this.
  const list = await cs.parallels(csId).catch(() => [] as Parallel[]);
  return list.map((p) => ({ p, s: score(p) })).sort((a, b) => b.s - a.s).map(({ p }) => p);
}
