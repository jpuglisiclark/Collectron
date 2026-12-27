import type { Card } from './types.ts';

const COLS: [string, keyof Card][] = [['Player', 'player'], ['Sport', 'sport'], ['Team', 'team'], ['Year', 'year'], ['Brand', 'brand'], ['Set', 'set'], ['Card Number', 'number'], ['Parallel / Insert', 'parallel'], ['Serial Number', 'serial'], ['Rookie', 'rookie'], ['Autograph', 'auto'], ['Relic', 'relic'], ['Grading Company', 'gradeCo'], ['Grade', 'grade'], ['Cert Number', 'cert'], ['Condition', 'condition'], ['Quantity', 'qty'], ['Price Paid', 'paid'], ['Estimated Value', 'value'], ['Value Based On', 'valueNote'], ['Location', 'location'], ['Notes', 'notes'], ['Date Added', 'added']];

export const localDay = (t: number) => {
  const d = new Date(t);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
};
type Cell = string | number;
/** Columns the app no longer asks for appear only if older cards have something in them. */
const colsFor = (cards: Card[]) => COLS.filter(([, k]) => !['paid', 'location', 'notes'].includes(k) || cards.some((c) => c[k]));
export const toRows = (cards: Card[]): Cell[][] => {
  const cols = colsFor(cards);
  return [cols.map((c) => c[0]), ...cards.map((c) => cols.map(([, k]) => (k === 'added' ? localDay(c.added) : typeof c[k] === 'boolean' ? (c[k] ? 'Yes' : '') : ((c[k] ?? '') as Cell))))];
};

/** Text that a spreadsheet would run as a formula gets a leading apostrophe. */
const safe = (v: Cell) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v));
export const toCsv = (cards: Card[]) =>
  '\ufeff' + toRows(cards).map((r) => r.map((v) => { const s = safe(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(',')).join('\r\n');

/** A one-sheet .xlsx. Text stays text, so a 5/10 serial number doesn't turn into a date. */
export function toXlsx(cards: Card[]): Uint8Array {
  const rows = toRows(cards), cols = colsFor(cards);
  // eslint-disable-next-line no-control-regex
  const esc = (s: string) => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const col = (i: number) => (i > 25 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const sheet = `${head}<worksheet xmlns="${main}"><cols>${cols.map(([n, k], i) => `<col min="${i + 1}" max="${i + 1}" width="${['player', 'set', 'notes'].includes(k) ? 28 : n.length + 3}" customWidth="1"/>`).join('')}</cols><sheetData>${rows
    .map((r, y) => `<row r="${y + 1}">${r.map((v, x) => (v === '' ? '' : typeof v === 'number' ? `<c r="${col(x)}${y + 1}"><v>${v}</v></c>` : `<c r="${col(x)}${y + 1}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`)).join('')}</row>`)
    .join('')}</sheetData><autoFilter ref="A1:${col(cols.length - 1)}${rows.length}"/></worksheet>`;
  return zip({
    '[Content_Types].xml': `${head}<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    '_rels/.rels': `${head}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${head}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Cards" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${head}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': sheet,
  });
}

function crc32(b: Uint8Array) {
  let c = ~0;
  for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
  return ~c >>> 0;
}
/** An uncompressed zip, which is all an .xlsx needs. */
function zip(files: Record<string, string>): Uint8Array {
  const enc = new TextEncoder(), parts: Uint8Array[] = [], dir: Uint8Array[] = [];
  let at = 0;
  const rec = (sig: number, fields: [number, 2 | 4][]) => {
    const d = new DataView(new ArrayBuffer(4 + fields.reduce((a, f) => a + f[1], 0)));
    d.setUint32(0, sig, true);
    let o = 4;
    for (const [v, n] of fields) { if (n === 2) d.setUint16(o, v, true); else d.setUint32(o, v, true); o += n; }
    return new Uint8Array(d.buffer);
  };
  for (const [name, text] of Object.entries(files)) {
    const n = enc.encode(name), b = enc.encode(text);
    const common: [number, 2 | 4][] = [[20, 2], [0x800, 2], [0, 2], [0, 2], [0x21, 2], [crc32(b), 4], [b.length, 4], [b.length, 4], [n.length, 2], [0, 2]];
    const local = rec(0x04034b50, common);
    parts.push(local, n, b);
    dir.push(rec(0x02014b50, [[20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [at, 4]]), n);
    at += local.length + n.length + b.length;
  }
  const size = dir.reduce((a, x) => a + x.length, 0), count = Object.keys(files).length;
  const all = [...parts, ...dir, rec(0x06054b50, [[0, 2], [0, 2], [count, 2], [count, 2], [size, 4], [at, 4], [0, 2]])];
  const out = new Uint8Array(all.reduce((a, x) => a + x.length, 0));
  let o = 0;
  for (const x of all) { out.set(x, o); o += x.length; }
  return out;
}
