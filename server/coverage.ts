/** Which Topps sets can CardSight scan? Reads set names and counts only: one lookup per year. */
import fs from 'node:fs';
import { cardSight } from './cardsight.ts';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const key = process.env.CARDSIGHT_API_KEY?.trim();
if (!key) { console.error('Set CARDSIGHT_API_KEY first.'); process.exit(1); }
const years = process.argv.slice(2).filter((a) => /^\d{4}$/.test(a));
const cs = cardSight(key);
for (const year of years.length ? years : ['1973', '2014']) {
  const sets = await cs.sets(year, 'Topps');
  const main = sets.filter((s) => /^(topps|topps baseball|topps (series|update).*|(series|update).*)$/i.test(s.releaseName) && /^base/i.test(s.name));
  console.log(`\n${year} Topps: ${sets.length}${sets.length === 100 ? ' or more' : ''} sets listed`);
  for (const s of main.length ? main : sets) console.log(`  ${s.is_identifiable ? 'can scan ' : 'NOT ready'}  ${s.releaseName} / ${s.name}: ${s.cardCount} cards, ${s.parallelCount} parallels`);
}
