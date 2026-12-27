import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.ts';
import { cardSight, recordsFor, toMatch } from '../server/cardsight.ts';
import { estimate, sameCard, type Listing } from '../server/pricing.ts';
import { matchRead, rank } from '../server/match.ts';
import { claudeReader, type CardRead } from '../server/reader.ts';
import { openDb } from '../server/db.ts';
import { toCsv } from '../shared/export.ts';
import { blankCard } from '../shared/types.ts';
import { Steady } from '../client/src/steady.ts';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const judge = { confidence: 'High', card: { id: 'c1', setId: 's1', year: '2014', manufacturer: 'Topps', releaseName: 'Topps', setName: 'Base Set', name: 'Mike Trout', number: '1', attributes: ['Rookie'], parallelSuggestions: [{ id: 'p1', name: 'Gold', numberedTo: 2014, confidence: 'High' }] }, grading: { company: { name: 'PSA' }, grade: { value: '10' }, certNumber: '123' } };
const replies: Record<string, any> = {
  '/v1/identify/card/baseball': { success: true, detections: [judge], detectedCount: 1 },
  '/v1/pricing/c1': { raw: { records: [5, 1, 3].map((price) => ({ price, listing_type: 'auction' })) }, graded: [{ company_name: 'PSA', grades: [{ grade_value: '10', records: [{ price: 100 }, { price: 200 }] }] }] },
};
function setup(opts: any = {}) {
  const fetcher = vi.fn(async (url: any, _init?: any) => { const u = new URL(url); return replies[u.pathname] ? Response.json(replies[u.pathname]) : Response.json({ error: 'x' }, { status: opts.status ?? 404 }); });
  const db = openDb(':memory:'), app = createApp({ db, cardsight: (on) => cardSight('secret-key', on, fetcher as any), auth: async (r) => r.header('x-user') ?? null, monthlyCalls: 3, ...opts });
  const as = (u: string) => ({ get: (p: string) => request(app).get(p).set('x-user', u), post: (p: string) => request(app).post(p).set('x-user', u), patch: (p: string) => request(app).patch(p).set('x-user', u), del: (p: string) => request(app).delete(p).set('x-user', u) });
  return { app, db, fetcher, ann: as('ann@x.com'), bob: as('bob@x.com') };
}
const scan = (u: any) => u.post('/api/scan?segment=baseball').set('Content-Type', 'image/jpeg').send(JPEG);

const read = (r: Partial<CardRead>): CardRead => ({ player: '', team: '', sport: '', year: '', yearPrinted: false, brand: '', set: '', insert: '', number: '', parallel: '', serial: '', rookie: false, auto: false, relic: false, gradeCo: '', grade: '', cert: '', ...r });
const cat = (year: string, set: string, number: string, player = 'Ben Bishop', brand = 'Upper Deck') => ({ csId: `${year}${number}`, year, set, number, player, brand, sport: 'Hockey' });
const bishops = [cat('2016-17', 'Upper Deck - Shining Stars', 'SS-41'), cat('2014-15', 'Upper Deck - Shining Stars', 'SS-19')];
const bishop = read({ player: 'BEN BISHOP', brand: 'Upper Deck', set: 'Upper Deck', insert: 'Shining Stars', team: 'Lightning' });

describe('reading with Claude', () => {
  it('asks when the front leaves two years open, and knows once the back is read', () => {
    expect(rank(bishop, bishops)).toMatchObject({ sure: false, cards: [{}, {}] });
    expect(rank(read({ ...bishop, year: '2016', yearPrinted: true, number: 'SS41' }), bishops)).toEqual({ sure: true, cards: [bishops[0]] });
    // A guess at the year only changes the order.
    expect(rank(read({ ...bishop, year: '2014-15' }), bishops)).toMatchObject({ sure: false, cards: [{ year: '2014-15' }, { year: '2016-17' }] });
  });
  it('never settles for another product, year or player', () => {
    const now = read({ player: 'Jackson Holliday', brand: 'Topps', set: 'Topps Now', year: '2024', yearPrinted: true });
    expect(rank(now, [cat('2026', 'Topps Now Road to Opening Day', 'OD-8', 'Jackson Holliday', 'Topps'), cat('2024', 'Topps Update', 'US50', 'Jackson Holliday', 'Topps')]).cards).toEqual([]);
    expect(rank(bishop, [{ ...bishops[0], player: 'Kari Lehtonen' }]).cards).toEqual([]);
    const trout = read({ player: 'Mike Trout', brand: 'Topps', set: 'Topps Series 1', year: '2014', yearPrinted: true });
    const list = [cat('2014', 'Topps', '1', 'Mike Trout', 'Topps'), cat('2014', 'Topps', '364', 'Mike Trout', 'Topps'), cat('2014', 'Topps Chrome', '1', 'Mike Trout', 'Topps')];
    expect(rank(trout, list)).toMatchObject({ sure: false, cards: [{ number: '1', set: 'Topps' }, { number: '364' }] });
    expect(rank(read({ ...trout, number: '1' }), list)).toMatchObject({ sure: true, cards: [{ number: '1', set: 'Topps' }] });
    // A number that isn't in the set was probably misread.
    expect(rank(read({ ...trout, number: '7' }), list).sure).toBe(false);
  });
  it('searches without the number, and keeps what makes this copy special', async () => {
    const search = vi.fn(async (..._: any[]) => [bishops[0]]), parallels = vi.fn(async () => [{ id: 'a', name: 'Red' }, { id: 'b', name: 'Gold', numberedTo: 50 }]);
    const m = await matchRead(read({ ...bishop, year: '2016-17', yearPrinted: true, number: 'SS-41', parallel: 'Gold', serial: '12/50' }), { search, parallels } as any);
    expect(search.mock.calls).toEqual([['BEN BISHOP Upper Deck Shining Stars', '', { year: '2016-17', take: 100 }]]);
    expect(m).toMatchObject({ confidence: 'High', card: { player: 'Ben Bishop', team: 'Lightning', serial: '12/50' }, parallels: [{ id: 'b' }, { id: 'a' }] });
  });
  it('reads a front, then both sides, without using CardSight to scan', async () => {
    const photos: Buffer[][] = [], reader = { read: async (p: Buffer[]) => { photos.push(p); return [bishop]; } };
    const { ann, bob, fetcher } = setup({ reader, status: 429 });
    const front = (await scan(ann)).body;
    // CardSight failed, but what was read isn't lost.
    expect(front).toMatchObject({ found: 1, matches: [{ confidence: 'None', read: { player: 'BEN BISHOP', set: 'Upper Deck - Shining Stars' } }] });
    expect(front.messages[0]).toMatch(/CardSight is limiting/);
    const side = (u: any) => u.post(`/api/scan?front=${front.photo}`).set('Content-Type', 'image/jpeg').send(JPEG);
    const both = (await side(ann)).body;
    expect(both.photo).toBe(front.photo);
    expect((await ann.get(`/api/photos/${both.back}`)).status).toBe(200);
    expect(photos.map((p) => p.length)).toEqual([1, 2]);
    expect((await side(bob)).status).toBe(404);
    expect(fetcher.mock.calls.every(([u]) => !String(u).includes('identify'))).toBe(true);
  });
  it('sends the photo to Claude and explains failures', async () => {
    const answer = (stop_reason: string, text: string) => Response.json({ id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason, content: [{ type: 'thinking', thinking: '', signature: 's' }, { type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } });
    const seen: any[] = [], via = (res: () => Response) => claudeReader('claude-key', 'claude-haiku-5-5', (async (u: any, i: any) => { seen.push([String(u), new Headers(i.headers).get('authorization'), JSON.parse(i.body)]); return res(); }) as any).read([JPEG]);
    expect(await via(() => answer('end_turn', JSON.stringify({ cards: [bishop] })))).toEqual([bishop]);
    const [url, key, body] = seen[0];
    expect([url, key, body.model, body.messages[0].content[0].source.data]).toEqual(['https://api.anthropic.com/v1/messages', 'Bearer claude-key', 'claude-haiku-5-5', JPEG.toString('base64')]);
    expect(body.output_config).toMatchObject({ effort: 'low', format: { type: 'json_schema' } });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(via(() => answer('refusal', ''))).rejects.toThrow(/Try again/);
    await expect(via(() => answer('max_tokens', '{"cards": ['))).rejects.toThrow(/Try again/);
    const bad = (status: number, message: string) => via(() => Response.json({ type: 'error', error: { type: 'x', message } }, { status }));
    await expect(bad(401, 'invalid x-api-key')).rejects.toThrow(/ANTHROPIC_API_KEY/);
    await expect(bad(400, 'Your credit balance is too low')).rejects.toThrow(/out of credit/);
    quiet.mockRestore();
  });
});

describe('api', () => {
  it('needs sign-in', async () => {
    const { app } = setup();
    expect((await request(app).get('/api/cards')).status).toBe(401);
    expect((await request(app).get('/api/health')).status).toBe(200);
  });
  it('scans, saves, and keeps people apart', async () => {
    const { ann, bob, fetcher } = setup();
    const s = (await scan(ann)).body;
    expect(s.matches[0]).toMatchObject({ confidence: 'High', card: { player: 'Mike Trout', csId: 'c1', set: 'Topps', gradeCo: 'PSA', grade: '10', rookie: true }, parallels: [{ name: 'Gold', numberedTo: 2014 }] });
    expect(fetcher.mock.calls[0][1].headers['X-API-Key']).toBe('secret-key');
    expect(JSON.stringify(s)).not.toContain('secret-key');
    const { card } = (await ann.post('/api/cards').send({ card: { ...s.matches[0].card, photo: s.photo } })).body;
    expect((await ann.get(`/api/photos/${s.photo}`)).status).toBe(200);
    expect((await bob.get(`/api/photos/${s.photo}`)).status).toBe(404);
    expect((await bob.get('/api/cards')).body).toEqual([]);
    expect((await bob.patch(`/api/cards/${card.id}`).send({ player: 'x' })).status).toBe(404);
    expect((await bob.del(`/api/cards/${card.id}`)).status).toBe(404);
    // Someone else's photo can't be attached either.
    expect((await bob.post('/api/cards').send({ card: { player: 'x', photo: s.photo } })).body.card.photo).toBe('');
    expect((await ann.del(`/api/cards/${card.id}`)).status).toBe(200);
  });
  it('keeps a front and a back, and clears out only unused photos', async () => {
    const { ann, bob, db } = setup();
    const up = async (who: any) => (await who.post('/api/photos').set('Content-Type', 'image/jpeg').send(JPEG)).body.photo as string;
    const [front, back, spare, theirs] = [await up(ann), await up(ann), await up(ann), await up(bob)];
    const { card } = (await ann.post('/api/cards').send({ card: { player: 'A', photo: front } })).body;
    expect((await ann.patch(`/api/cards/${card.id}`).send({ back: theirs })).body.back).toBe('');
    expect((await ann.patch(`/api/cards/${card.id}`).send({ back })).body).toMatchObject({ photo: front, back });
    db.exec('UPDATE photos SET created = 0');
    createApp({ db });
    const left = (db.prepare('SELECT id FROM photos').all() as any[]).map((r) => r.id);
    expect(left.sort()).toEqual([front, back].sort());
    expect(left).not.toContain(spare);
  });
  it('adds copies to the quantity, but never for numbered or graded cards', async () => {
    const { ann } = setup();
    const add = async (c: any) => (await ann.post('/api/cards').send({ card: { player: 'A', csId: 'c1', ...c }, merge: true })).body;
    expect((await add({})).merged).toBe(false);
    expect(await add({})).toMatchObject({ merged: true, card: { qty: 2 } });
    expect((await add({ parallelId: 'p1' })).merged).toBe(false);
    for (let i = 0; i < 2; i++) { expect((await add({ serial: '1/5' })).merged).toBe(false); expect((await add({ gradeCo: 'PSA' })).merged).toBe(false); }
  });
  it('cleans what it is sent', async () => {
    const { ann } = setup();
    const { card } = (await ann.post('/api/cards').send({ card: { player: ' A ', qty: '-3', paid: '$1,200.50', evil: 1, rookie: 'yes' } })).body;
    expect(card).toMatchObject({ player: 'A', qty: 3, paid: 1200.5, rookie: false });
    expect(card.evil).toBeUndefined();
    expect((await ann.post('/api/cards').send({ card: {} })).status).toBe(400);
    expect((await ann.post('/api/scan?segment=../x').set('Content-Type', 'image/jpeg').send(JPEG)).status).toBe(400);
    expect((await ann.post('/api/scan?segment=').set('Content-Type', 'image/jpeg').send(Buffer.from('hello'))).status).toBe(400);
  });
  it('finds a card from another sport than the one chosen', async () => {
    const seen: string[] = [];
    const f: any = async (u: string) => {
      const p = new URL(u).pathname; seen.push(p);
      if (p.endsWith('/segments')) return Response.json({ segments: [{ id: 'sh', name: 'Hockey' }] });
      return Response.json(p.endsWith('/card') ? { detections: [{ confidence: 'High', card: { id: 'b', name: 'Ben Bishop', segmentId: 'sh' } }], detectedCount: 1 } : { detections: [], detectedCount: p.endsWith('/baseball') ? 1 : 0, messages: [{ type: 'warning', message: 'Glare' }] });
    };
    const cs = cardSight('k', undefined, f);
    expect((await cs.identify(JPEG, 'baseball')).matches[0].card).toMatchObject({ player: 'Ben Bishop', sport: 'Hockey' });
    expect(seen).toEqual(['/v1/identify/card/baseball', '/v1/identify/card', '/v1/catalog/segments']);
    // The sport names are asked for once, and a photo with no card in it isn't tried twice.
    seen.length = 0; await cs.identify(JPEG, '');
    expect(await cs.identify(JPEG, 'hockey')).toMatchObject({ found: 0, messages: ['Glare'] });
    expect(seen).toEqual(['/v1/identify/card', '/v1/identify/card/hockey']);
  });
  it('checks which sets can be scanned', async () => {
    const f: any = async (u: string) => Response.json(u.includes('/check/set/') ? { is_identifiable: u.endsWith('s1') } : { results: [{ id: 's1', year: '2024', releaseName: 'Topps Now', name: 'Base Set', segmentName: 'Baseball' }, { id: 's2', year: '2016', releaseName: 'Upper Deck', setName: 'Shining Stars' }] });
    expect(await cardSight('k', undefined, f).canScan('x')).toEqual([{ name: '2024 Topps Now (Baseball)', ok: true }, { name: '2016 Upper Deck - Shining Stars', ok: false }]);
  });
  it('prices a typed-in card from listing titles alone', async () => {
    const seen: string[] = [], l = (price: number, title: string, x = {}) => ({ price, title, listing_type: 'auction', date: new Date().toISOString(), ...x });
    const f: any = async (u: string) => { seen.push(new URL(u).pathname); return Response.json({ results: [l(5, '2024 Topps Now #51 Jackson Holliday RC'), l(6, '2024 TOPPS NOW Jackson Holliday 51'), l(7, 'Jackson Holliday 2024 Topps Now #51'), l(90, '2024 Topps #51 Jackson Holliday'), l(80, '2024 Topps Now #51 Jackson Holliday', { matched_card: { id: 'x' } })] }); };
    const { ann } = setup({ cardsight: (on: any) => cardSight('k', on, f) });
    const card = { player: 'Jackson Holliday', year: '2024', brand: 'Topps', set: 'Topps Now', number: '51' };
    expect((await ann.get(`/api/price/-?${new URLSearchParams(card)}`)).body).toMatchObject({ value: 6 });
    expect(seen).toEqual(['/v1/pricing/search']);
    expect((await ann.post('/api/cards').send({ card, merge: true })).body.card).toMatchObject({ ...card, csId: '' });
  });
  it('stops at the monthly limit and caches prices', async () => {
    const { ann, fetcher } = setup();
    expect((await ann.get('/api/price/c1')).body).toMatchObject({ value: 3, basis: 'sales' });
    await ann.get('/api/price/c1');
    expect(fetcher).toHaveBeenCalledTimes(1);
    await scan(ann); await scan(ann);
    expect((await scan(ann)).status).toBe(429);
    expect((await ann.get('/api/me')).body).toMatchObject({ callsUsed: 3, callsLimit: 3 });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('works without a key, apart from scanning', async () => {
    const { ann } = setup({ cardsight: undefined });
    expect((await ann.get('/api/me')).body.keySet).toBe(false);
    expect((await scan(ann)).status).toBe(503);
  });
  it('explains a refused key', async () => {
    const { ann } = setup({ status: 401 });
    expect((await ann.get('/api/parallels/c1')).body.error).toMatch(/API key/);
  });
});
describe('helpers', () => {
  it('reads partial matches', () => {
    expect(toMatch({ confidence: 'High', card: {} }, '')).toMatchObject({ confidence: 'None', card: null });
    expect(toMatch({ confidence: 'High', card: { setId: 's', year: '1973', releaseName: 'Topps' } }, '')).toMatchObject({ confidence: 'None', card: { year: '1973' } });
  });
  it('prices graded cards from their own grade', () => {
    const r = replies['/v1/pricing/c1'];
    expect(recordsFor(r, 'PSA', '10 OC').map((x) => x.price)).toEqual([100, 200]);
    expect(recordsFor(r, 'PSA', '4')).toEqual([]);
    expect(recordsFor(r)).toHaveLength(3);
  });
  it('estimates from the best evidence there is', () => {
    const now = Date.parse('2026-12-27'), l = (price: number, sold: boolean, date = '2026-11-01', title = '1973 Topps'): Listing => ({ price, sold, date, title });
    const est = (...x: Listing[]) => estimate(x, now);
    expect(est(l(1, true), l(2, true), l(9, true), l(500, false))).toMatchObject({ value: 2, basis: 'sales' });
    expect(est(l(4, true, '2023-01-01'), l(5, true, '2023-01-01'), l(6, true, '2023-01-01'))).toMatchObject({ value: 5, basis: 'rough' });
    // One high sale can't outweigh copies on offer for less.
    expect(est(l(20, true), l(2, false), l(2, false), l(3, false))).toMatchObject({ value: 2, basis: 'rough' });
    expect(est(l(1, false), l(2, false), l(3, false), l(4, false), l(90, false))).toMatchObject({ value: 2, basis: 'asking' });
    expect(est(l(40, true, undefined, '1973 Topps lot of 50'), l(3, false, undefined, 'REPRINT 1973'))).toMatchObject({ value: null, basis: 'none' });
    expect(est(l(5, false, '2020-01-01'))).toMatchObject({ value: null });
  });
  it('only trusts titles that are clearly the card', () => {
    const c = { csId: 'c', player: 'José Cardenal', year: '1973', brand: 'Topps', number: '393' };
    const ok = (title: string, x = {}) => sameCard({ title, ...x }, c);
    expect(ok('1973 Topps #393 Jose Cardenal Cubs')).toBe(true);
    expect(ok('1973 Topps #39 Jose Cardenal')).toBe(false);
    expect(ok('1974 Topps #393 Jose Cardenal')).toBe(false);
    expect(ok('1973 Topps Chrome #393 Jose Cardenal')).toBe(false);
    expect(ok('1973 Topps #393 Jose Cardenal PSA 8')).toBe(false);
    expect(ok('1973 Topps #393 Jose Cardenal', { matched_card: { id: 'other' } })).toBe(false);
    expect(sameCard({ title: '1973 Topps #393 Jose Cardenal PSA 8' }, { ...c, gradeCo: 'PSA', grade: '8' })).toBe(true);
  });
  it('tries wider price sources only when it has to', async () => {
    const seen: string[] = [];
    const f: any = async (u: string) => { const p = new URL(u).pathname; seen.push(p); return Response.json(p.includes('marketplace') ? { raw: { records: [{ price: 2, listing_type: 'fixed', title: 'x' }, { price: null, listing_type: 'search', title: 'x' }] } } : {}); };
    expect(await cardSight('k', undefined, f).price({ csId: 'c' })).toMatchObject({ value: 2, basis: 'asking' });
    expect(seen).toEqual(['/v1/pricing/c', '/v1/pricing/search', '/v1/marketplace/c']);
  });
  it('makes a safe CSV', () => {
    expect(toCsv([{ ...blankCard(), id: '1', added: 0, player: '=HYPERLINK("x")', notes: 'a,b' }])).toContain(`"'=HYPERLINK(""x"")"`);
  });
  it('takes one picture per card held still', () => {
    const s = new Steady(), f = (seed: number) => Float32Array.from({ length: 1408 }, (_, i) => ((i * seed) % 7) * 30);
    const feed = (x: Float32Array, n: number) => Array.from({ length: n }, () => s.push(x)).filter(Boolean).length;
    expect(feed(new Float32Array(1408).fill(90), 10)).toBe(0);
    expect(feed(f(3), 20)).toBe(1);
    expect(feed(f(5), 20)).toBe(1);
  });
});
