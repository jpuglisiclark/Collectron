export const SPORTS = ['Baseball', 'Basketball', 'Football', 'Hockey', 'Soccer', 'Golf', 'Tennis', 'Racing', 'Boxing', 'MMA', 'Wrestling', 'Other'];
export const CONDITIONS = ['Gem mint', 'Mint', 'Near mint', 'Excellent', 'Very good', 'Good', 'Fair', 'Poor'];
/** Sports the scanner can be narrowed to; '' looks across everything. */
export const SEGMENTS: [string, string][] = [['', 'Any sport'], ['baseball', 'Baseball'], ['basketball', 'Basketball'], ['football', 'Football'], ['hockey', 'Hockey'], ['soccer', 'Soccer']];

export const TEXT_FIELDS = ['player', 'sport', 'team', 'year', 'brand', 'set', 'number', 'parallel', 'serial', 'gradeCo', 'grade', 'cert', 'condition', 'location', 'notes', 'csId', 'parallelId', 'photo', 'back', 'valueNote'] as const;
export const FLAG_FIELDS = ['rookie', 'auto', 'relic', 'review'] as const;
type Text = Record<(typeof TEXT_FIELDS)[number], string>;
type Flags = Record<(typeof FLAG_FIELDS)[number], boolean>;

/** A card in someone's collection. `photo` (the front) and `back` are ids of stored photos. csId and parallelId are CardSight's ids. */
export interface CardData extends Text, Flags {
  qty: number;
  paid: number | null;
  value: number | null;
  /** When `value` was looked up; null when typed by hand. `valueNote` says what it's based on. */
  valueAt: number | null;
}
export interface Card extends CardData { id: string; added: number }

export interface Parallel { id: string; name: string; numberedTo?: number; confidence?: string }
/** One card found in a photo. */
export interface Match {
  confidence: 'High' | 'Medium' | 'Low' | 'None';
  /** Set when the exact card is known. */
  card: Partial<CardData> | null;
  /** Other cards it might be. */
  options: Partial<CardData>[];
  parallels: Parallel[];
  /** What Claude read off the card, for typing it in when the catalog doesn't have it. */
  read?: Partial<CardData>;
}
export interface ScanResult { photo: string; back?: string; matches: Match[]; found: number; messages: string[] }
/** `basis` runs from solid (recent sales) to shaky (asking prices only). */
export interface Price { value: number | null; basis: 'sales' | 'rough' | 'asking' | 'none'; note: string; low: number | null; high: number | null }
export interface Me { email: string | null; keySet: boolean; /** Claude reads the cards; otherwise CardSight does. */ reader: boolean; callsUsed: number; callsLimit: number }

export const cardTitle = (c: Partial<CardData>) =>
  [c.year, c.brand && !c.set?.toLowerCase().startsWith(c.brand.toLowerCase()) ? c.brand : '', c.set, c.number && `#${c.number.replace(/^#/, '')}`].filter(Boolean).join(' ');

export function blankCard(): CardData {
  const c: any = { qty: 1, paid: null, value: null, valueAt: null };
  for (const k of TEXT_FIELDS) c[k] = '';
  for (const k of FLAG_FIELDS) c[k] = false;
  return c;
}
