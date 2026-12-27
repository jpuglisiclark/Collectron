import fs from 'node:fs';
import path from 'node:path';
import { cloudflareAccess } from './access.ts';
import { createApp } from './app.ts';
import { cardSight } from './cardsight.ts';
import { openDb } from './db.ts';
import { claudeReader } from './reader.ts';

// Docker passes the settings in; without Docker they're read from .env.
if (fs.existsSync('.env')) process.loadEnvFile('.env');

const port = Number(process.env.PORT || 3002);
const key = process.env.CARDSIGHT_API_KEY?.trim();
const claudeKey = process.env.ANTHROPIC_API_KEY?.trim();
const model = process.env.CLAUDE_MODEL?.trim() || 'claude-haiku-5-5';
const monthlyCalls = Number(process.env.CARDSIGHT_MONTHLY_CALLS || 750);
if (!Number.isFinite(monthlyCalls) || monthlyCalls < 0) throw new Error('CARDSIGHT_MONTHLY_CALLS must be a number (0 for no limit).');
const team = process.env.CF_ACCESS_TEAM_DOMAIN?.trim();
const aud = process.env.CF_ACCESS_AUD?.trim();
if (!!team !== !!aud) throw new Error('Set both CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD (or neither).');

const db = openDb(process.env.DB_PATH || path.resolve('data/cards.db'));
const app = createApp({
  db,
  cardsight: key ? (onCall) => cardSight(key, onCall) : undefined,
  reader: claudeKey ? claudeReader(claudeKey, model) : undefined,
  auth: team && aud ? cloudflareAccess({ teamDomain: team, audience: aud }) : undefined,
  monthlyCalls,
  staticDir: path.resolve('dist'),
});
console.log(team ? `Sign-in: Cloudflare Access (${team})` : 'Sign-in: OFF. Anyone who can reach this site shares one collection and your CardSight plan.');
console.log(key ? `Scanning: ${claudeKey ? `read by Claude (${model})` : 'CardSight only, until ANTHROPIC_API_KEY is set'}, up to ${monthlyCalls || 'unlimited'} CardSight lookups a month` : 'Scanning: off until CARDSIGHT_API_KEY is set');
const server = app.listen(port, () => console.log(`Collectron listening on port ${port}`));
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => { server.close(() => { db.close(); process.exit(0); }); server.closeIdleConnections(); setTimeout(() => process.exit(0), 5000).unref(); });
