/** Can CardSight scan a set? node --import tsx server/check.ts "2024 topps now" (one lookup per search) */
import fs from 'node:fs';
import { cardSight } from './cardsight.ts';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const key = process.env.CARDSIGHT_API_KEY?.trim();
if (!key) { console.error('Set CARDSIGHT_API_KEY first.'); process.exit(1); }
const searches = process.argv.slice(2);
if (!searches.length) { console.error('Say what to look for, in quotes: "2024 topps now"'); process.exit(1); }
for (const q of searches) {
  const sets = await cardSight(key).canScan(q);
  console.log(`\n${q}${sets.length ? '' : ': no such set in the catalog'}`);
  for (const s of sets) console.log(`  ${s.ok ? 'can scan ' : 'NOT ready'}  ${s.name}`);
}
