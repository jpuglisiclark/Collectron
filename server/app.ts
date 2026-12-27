import express, { type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Authenticator } from './access.ts';
import type { DB } from './db.ts';
import { CardSightError, type CardSight } from './cardsight.ts';
import { matchRead, readCard } from './match.ts';
import { ReaderError, type Reader } from './reader.ts';
import { blankCard, FLAG_FIELDS, SEGMENTS, TEXT_FIELDS, type Card, type CardData, type Match, type Me, type Price } from '../shared/types.ts';

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
export interface AppOptions {
  db: DB;
  /** Built with the call counter below; undefined until an API key is set. */
  cardsight?: (onCall: () => void) => CardSight;
  /** Reads cards from photos. Without it CardSight's own scanner is used. */
  reader?: Reader;
  /** Without it everyone shares one collection, so only leave it off for private use. */
  auth?: Authenticator;
  /** Refuse to go over this many CardSight calls in a calendar month (UTC). 0 = no limit. */
  monthlyCalls?: number;
  staticDir?: string;
}
const DAY = 86_400_000;
const month = () => new Date().toISOString().slice(0, 7);
const userOf = (req: Request): string => (req as any).user;

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n >= 0 ? n : null;
};
/** Keeps only known fields, each with the right type. */
function clean(input: any, base: CardData = blankCard()): CardData {
  const c: any = { ...base };
  if (!input || typeof input !== 'object') return c;
  for (const k of TEXT_FIELDS) if (k in input) c[k] = String(input[k] ?? '').trim().slice(0, k === 'notes' ? 2000 : 200);
  for (const k of FLAG_FIELDS) if (k in input) c[k] = input[k] === true;
  for (const k of ['paid', 'value', 'valueAt']) if (k in input) c[k] = num(input[k]);
  if ('qty' in input) c.qty = Math.min(99_999, Math.max(1, Math.round(num(input.qty) ?? 1)));
  return c;
}

export function createApp({ db, cardsight, reader, auth, monthlyCalls = 0, staticDir }: AppOptions) {
  const app = express();
  app.disable('x-powered-by');
  const callsUsed = () => ((db.prepare('SELECT n FROM calls WHERE month = ?').get(month()) as any)?.n as number) ?? 0;
  const cs = cardsight?.(() => {
    if (monthlyCalls && callsUsed() >= monthlyCalls) throw new CardSightError(429, `This month’s ${monthlyCalls} CardSight lookups are used up.`);
    db.prepare('INSERT INTO calls (month, n) VALUES (?, 1) ON CONFLICT(month) DO UPDATE SET n = n + 1').run(month());
  });
  const needCs = (): CardSight => {
    if (!cs) throw new HttpError(503, 'Scanning is not set up yet. Add CARDSIGHT_API_KEY on the server.');
    return cs;
  };
  const wrap = (fn: (req: Request, res: Response) => unknown) => (req: Request, res: Response, next: NextFunction) => Promise.resolve().then(() => fn(req, res)).catch(next);

  app.get('/api/health', (_req, res) => void res.json({ ok: true }));
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!auth) { (req as any).user = 'local'; return next(); }
    auth(req).then((email) => {
      if (!email) return void res.status(401).json({ error: 'Please sign in' });
      (req as any).user = email;
      next();
    }).catch(next);
  });
  app.use('/api', express.json({ limit: '1mb' }));

  const toCard = (r: any): Card => ({ ...clean(JSON.parse(r.data)), id: r.id, added: r.added });
  const getCard = (req: Request): Card => {
    const r = db.prepare('SELECT * FROM cards WHERE id = ? AND user = ?').get(req.params.id, userOf(req));
    if (!r) throw new HttpError(404, 'That card is no longer in your collection');
    return toCard(r);
  };
  const listCards = (user: string) => (db.prepare('SELECT * FROM cards WHERE user = ? ORDER BY added DESC').all(user) as any[]).map(toCard);
  const ownPhoto = (user: string, c: CardData) => { for (const k of ['photo', 'back'] as const) if (c[k] && !db.prepare('SELECT 1 FROM photos WHERE id = ? AND user = ?').get(c[k], user)) c[k] = ''; };
  const save = (id: string, c: CardData) => { const { id: _i, added: _a, ...data } = c as Card; db.prepare('UPDATE cards SET data = ? WHERE id = ?').run(JSON.stringify(data), id); };
  const savePhoto = (user: string, jpeg: Buffer) => {
    const id = crypto.randomUUID();
    db.prepare('INSERT INTO photos (id, user, created, jpeg) VALUES (?, ?, ?, ?)').run(id, user, Date.now(), jpeg);
    return id;
  };
  /** Photos that never became a card, or whose card was deleted, go after a day (so Undo works). */
  const sweep = () => db.prepare(`DELETE FROM photos WHERE created < ? AND id NOT IN (${['photo', 'back'].map((k) => `SELECT json_extract(data, '$.${k}') FROM cards WHERE json_extract(data, '$.${k}') <> ''`).join(' UNION ')})`).run(Date.now() - DAY);
  sweep();
  setInterval(sweep, DAY / 4).unref();

  app.get('/api/me', wrap((req, res) => res.json({ email: auth ? userOf(req) : null, keySet: !!cs, reader: !!reader, callsUsed: callsUsed(), callsLimit: monthlyCalls } satisfies Me)));
  app.get('/api/cards', wrap((req, res) => res.json(listCards(userOf(req)))));

  app.post('/api/cards', wrap((req, res) => {
    const user = userOf(req), c = clean(req.body?.card);
    if (!c.player) throw new HttpError(400, 'The card needs a player name');
    ownPhoto(user, c);
    // Scanning another copy of a raw, unnumbered card adds to its quantity.
    if (req.body?.merge && c.csId && !c.serial && !c.gradeCo && !c.review) {
      const twin = listCards(user).find((o) => o.csId === c.csId && o.parallelId === c.parallelId && !o.serial && !o.gradeCo && !o.review);
      if (twin) { twin.qty += c.qty; save(twin.id, twin); return res.json({ card: twin, merged: true }); }
    }
    const id = crypto.randomUUID(), added = num(req.body?.card?.added) || Date.now();
    db.prepare('INSERT INTO cards (id, user, added, data) VALUES (?, ?, ?, ?)').run(id, user, added, JSON.stringify(c));
    res.status(201).json({ card: { ...c, id, added }, merged: false });
  }));
  app.patch('/api/cards/:id', wrap((req, res) => {
    const old = getCard(req), c = clean(req.body, old);
    if (!c.player) throw new HttpError(400, 'The card needs a player name');
    ownPhoto(userOf(req), c);
    save(old.id, c);
    res.json(getCard(req));
  }));
  app.delete('/api/cards/:id', wrap((req, res) => { db.prepare('DELETE FROM cards WHERE id = ?').run(getCard(req).id); res.json({ ok: true }); }));

  const jpegBody = express.raw({ type: 'image/jpeg', limit: '8mb' });
  const photoOf = (req: Request): Buffer => {
    const b = req.body;
    if (!Buffer.isBuffer(b) || b[0] !== 0xff || b[1] !== 0xd8) throw new HttpError(400, 'That photo could not be used');
    return b;
  };
  const segmentOf = (req: Request) => {
    const s = String(req.query.segment ?? '');
    if (!SEGMENTS.some(([k]) => k === s)) throw new HttpError(400, 'Unknown sport');
    return s;
  };
  app.post('/api/scan', jpegBody, wrap(async (req, res) => {
    const jpeg = photoOf(req), user = userOf(req), cs = needCs();
    if (!reader) {
      const r = await cs.identify(jpeg, segmentOf(req));
      return res.json({ ...r, photo: r.found ? savePhoto(user, jpeg) : '' });
    }
    // With `front`, this photo is the back of a card already photographed.
    const front = String(req.query.front ?? ''), old: any = front && db.prepare('SELECT jpeg FROM photos WHERE id = ? AND user = ?').get(front, user);
    if (front && !old) throw new HttpError(404, 'The front photo is gone. Scan the card again.');
    const reads = await reader.read(old ? [Buffer.from(old.jpeg), jpeg] : [jpeg]);
    const matches: Match[] = [], messages: string[] = [];
    for (const r of old ? reads.slice(0, 1) : reads) {
      // If CardSight is down or used up, what was read is still worth having.
      try { matches.push(await matchRead(r, cs)); } catch (e) {
        if (!(e instanceof CardSightError)) throw e;
        matches.push({ confidence: 'None', card: null, options: [], parallels: [], read: readCard(r) });
        if (!messages.length) messages.push(e.message);
      }
    }
    const id = old || reads.length ? savePhoto(user, jpeg) : '';
    res.json({ matches, found: matches.length, messages, ...(old ? { photo: front, back: id } : { photo: id }) });
  }));
  app.post('/api/photos', jpegBody, wrap((req, res) => res.status(201).json({ photo: savePhoto(userOf(req), photoOf(req)) })));
  app.get('/api/photos/:id', wrap((req, res) => {
    const r: any = db.prepare('SELECT jpeg FROM photos WHERE id = ? AND user = ?').get(req.params.id, userOf(req));
    if (!r) throw new HttpError(404, 'No photo');
    res.set('Cache-Control', 'private, max-age=31536000, immutable').type('jpeg').send(Buffer.from(r.jpeg));
  }));
  app.get('/api/search', wrap(async (req, res) => {
    const q = String(req.query.q ?? '').trim().slice(0, 100);
    if (q.length < 2) throw new HttpError(400, 'Type at least two letters');
    res.json(await needCs().search(q, segmentOf(req)));
  }));
  app.get('/api/parallels/:csId', wrap(async (req, res) => res.json(await needCs().parallels(req.params.csId))));

  // A short cache, so opening the same card twice doesn't spend two lookups.
  const prices = new Map<string, { at: number; price: Price }>();
  app.get('/api/price/:csId', wrap(async (req, res) => {
    const card: Partial<CardData> = { csId: req.params.csId === '-' ? '' : req.params.csId };
    for (const k of ['parallelId', 'parallel', 'gradeCo', 'grade', 'player', 'year', 'brand', 'set', 'number'] as const) card[k] = String(req.query[k] ?? '').slice(0, 200);
    const key = JSON.stringify(card), hit = prices.get(key);
    if (hit && Date.now() - hit.at < DAY) return res.json(hit.price);
    const price = await needCs().price(card);
    if (prices.size > 5000) prices.clear();
    prices.set(key, { at: Date.now(), price });
    res.json(price);
  }));

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')));
  if (staticDir && fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get('*', (_req, res) => res.sendFile(path.join(staticDir, 'index.html')));
  }
  app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    const status = err instanceof HttpError || err instanceof CardSightError || err instanceof ReaderError ? err.status : err?.type === 'entity.too.large' ? 413 : 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: status === 500 ? 'Something went wrong' : status === 413 ? 'That photo is too large' : err.message });
  });
  return app;
}
