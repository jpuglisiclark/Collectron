import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../server/app.ts';
import { cardSight, recordsFor, toMatch } from '../server/cardsight.ts';
import { estimate, sameCard, type Listing } from '../server/pricing.ts';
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
  it('stops at the monthly limit and caches prices', async () => {
    const { ann, fetcher } = setup();
    expect((await ann.get('/api/price/c1')).body).toMatchObject({ value: 3, basis: 'sales' });
    await ann.get('/api/price/c1');
    expect(fetcher).toHaveBeenCalledTimes(1);
    await scan(ann); await scan(ann);
    expect((await scan(ann)).status).toBe(429);
    expect((await ann.get('/api/me')).body).toMatchObject({ callsUsed: 3, callsLimit: 3 });
    expect(fetcher.mock.calls.filter(([u]) => !String(u).includes('subscription'))).toHaveLength(3);
  });
  it('uses the usage CardSight reports, without checking every time', async () => {
    let calls = 1, checks = 0, down = false;
    const f: any = async (u: string) => {
      if (!u.includes('/subscription/')) { calls++; return Response.json({ results: [] }); }
      checks++;
      return down ? Response.json({}, { status: 500 }) : Response.json({ calls, api_keys: [{ key: 'secret-key', calls: 1 }] });
    };
    const opts = { cardsight: (on: any) => cardSight('secret-key', on, f), monthlyCalls: 700 };
    calls = 500;
    const { ann } = setup(opts), me = async () => (await ann.get('/api/me')).body;
    const first = await me();
    expect(first).toMatchObject({ callsUsed: 500, callsLimit: 700, usageKnown: true });
    expect(JSON.stringify(first)).not.toContain('secret-key');
    await ann.get('/api/search?q=mays&segment=');
    expect(await me()).toMatchObject({ callsUsed: 501 });
    expect(checks).toBe(1);
    // Another key on the account has been busy; the next check picks that up.
    calls = 700;
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 660_000);
    try {
      await me(); await new Promise((r) => setTimeout(r, 20));
      expect(await me()).toMatchObject({ callsUsed: 700 });
      expect(checks).toBe(2);
    } finally { later.mockRestore(); }
    expect((await ann.get('/api/search?q=aaron&segment=')).status).toBe(429);
    down = true;
    expect((await setup(opts).ann.get('/api/me')).body).toMatchObject({ callsUsed: 0, usageKnown: false });
  });
  it('prices many cards with one or two lookups', async () => {
    const sent: any[] = [];
    const rec = (price: number, x = {}) => ({ price, listing_type: 'auction', title: 't', ...x });
    const f: any = async (u: string, init: any) => {
      const body = JSON.parse(init.body); sent.push([new URL(u).pathname, init.headers, body]);
      return Response.json({ results: body.card_ids.map((id: string) => id === 'bad' ? { card_id: id, success: false } : { card_id: id, success: true, data: { raw: { records: id === 'none' ? [] : [rec(1), rec(2), rec(3), rec(50, { parallel_id: 'gold' }), rec(60, { parallel_id: 'gold' }), rec(70, { parallel_id: 'gold' })] }, graded: [{ company_name: 'PSA', grades: [{ grade_value: '9', records: [rec(9), rec(9), rec(9)] }] }] } }) });
    };
    const { ann, bob } = setup({ cardsight: (on: any) => cardSight('k', on, f), monthlyCalls: 10 });
    const add = async (who: any, c: any) => (await who.post('/api/cards').send({ card: { player: 'A', ...c } })).body.card.id as string;
    const ids = [await add(ann, { csId: 'a' }), await add(ann, { csId: 'a' }), await add(ann, { csId: 'none' }), await add(ann, { csId: 'bad' }), await add(ann, { csId: 'a', parallelId: 'gold', parallel: 'Gold' }), await add(ann, { csId: 'a', gradeCo: 'PSA', grade: '9' }), await add(ann, { csId: 'a', value: 5 }), await add(bob, { csId: 'a' })];
    const got = new Map((await ann.post('/api/prices').send({ ids })).body.map((c: any) => [c.id, c.value]));
    expect(ids.map((i) => got.get(i))).toEqual([2, 2, null, undefined, 60, 9, undefined, undefined]);
    expect(sent.map((s) => s[0])).toEqual(['/v1/pricing/', '/v1/pricing/']);
    expect(sent[0][1]).toMatchObject({ 'X-API-Key': 'k', 'Content-Type': 'application/json' });
    expect(sent[0][2].card_ids.sort()).toEqual(['a', 'bad', 'none']);
    expect((await ann.get('/api/me')).body.callsUsed).toBe(2);
    // Nothing left to ask about, apart from the one CardSight had no answer for.
    expect((await ann.post('/api/prices').send({ ids: ids.filter((_, i) => i !== 3) })).body).toEqual([]);
    expect(sent).toHaveLength(2);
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
    expect(await cardSight('k', undefined, f).price({ csId: 'c' }, true)).toMatchObject({ value: 2, basis: 'asking' });
    expect(seen).toEqual(['/v1/pricing/search', '/v1/marketplace/c']);
    seen.length = 0;
    expect(await cardSight('k', undefined, f).price({ csId: 'c' })).toMatchObject({ value: null });
    expect(seen).toEqual(['/v1/pricing/c']);
  });
  it('makes a safe CSV', () => {
    expect(toCsv([{ ...blankCard(), id: '1', added: 0, player: '=HYPERLINK("x")', notes: 'a,b' }])).toContain(`"'=HYPERLINK(""x"")"`);
  });
  it('does not photograph an empty table twice', () => {
    const s = new Steady(), f = (seed: number) => Float32Array.from({ length: 1408 }, (_, i) => ((i * seed) % 7) * 30);
    const hold = (x: Float32Array) => [1, 2, 3, 4, 5].filter(() => s.push(x)).length;
    const table = f(1), a = f(2), b = f(3);
    expect(hold(table)).toBe(1); s.blank(s.shot!);
    expect([a, table, b, table].map(hold)).toEqual([1, 0, 1, 0]);
  });
  it('takes one picture per card held still', () => {
    const s = new Steady(), f = (seed: number) => Float32Array.from({ length: 1408 }, (_, i) => ((i * seed) % 7) * 30);
    const feed = (x: Float32Array, n: number) => Array.from({ length: n }, () => s.push(x)).filter(Boolean).length;
    expect(feed(new Float32Array(1408).fill(90), 10)).toBe(0);
    expect(feed(f(3), 20)).toBe(1);
    expect(feed(f(5), 20)).toBe(1);
  });
});
