/**
 * Reading cards with Claude: it reports what's printed on a card, and match.ts looks that up.
 * This is the only file that talks to Anthropic.
 */
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';

/** What was read off one card. Text is '' when it isn't there. */
export interface CardRead {
  player: string; team: string; sport: string; year: string;
  /** False when the year is only a guess from the design. */
  yearPrinted: boolean;
  brand: string; set: string; insert: string; number: string; parallel: string; serial: string;
  rookie: boolean; auto: boolean; relic: boolean; gradeCo: string; grade: string; cert: string;
}
/** Takes one photo, or the front and back of the same card. */
export interface Reader { read(photos: Buffer[]): Promise<CardRead[]> }

export class ReaderError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const text = (description: string) => ({ type: 'string', description }) as const;
const flag = (description: string) => ({ type: 'boolean', description }) as const;
const fields = {
  player: text('Player name as printed on the card or its grading label. Several players: separate with " / ".'),
  team: text('Team name'),
  sport: { type: 'string', enum: ['Baseball', 'Basketball', 'Football', 'Hockey', 'Soccer', 'Golf', 'Tennis', 'Racing', 'Boxing', 'MMA', 'Wrestling', 'Other', ''] } as const,
  year: text('Release year, such as "2014". Hockey and basketball sets that span a season: "2016-17".'),
  yearPrinted: flag('True only if a date, season, copyright year or grading label in the photo shows the year. False if you worked it out from the design.'),
  brand: text('Company, such as Topps, Panini or Upper Deck'),
  set: text('Main product the card came in, without the year, such as "Topps Chrome", "Topps Now", "Upper Deck" or "Donruss Optic"'),
  insert: text('Name of the insert or subset within that product, such as "Shining Stars". Empty for an ordinary base card.'),
  number: text('Card number, such as "50" or "SS-41". Not a jersey number, statistic or print run.'),
  parallel: text('Color or finish that sets this copy apart from the ordinary version, such as "Gold" or "Refractor". Empty unless clearly visible.'),
  serial: text('Stamped print run, such as "12/50"'),
  rookie: flag('Has a rookie mark such as an RC logo'),
  auto: flag('Has an autograph'),
  relic: flag('Has a piece of jersey, bat or other material set into it'),
  gradeCo: text('Grading company, only if the card is in a graded holder'),
  grade: text('Grade on the holder, such as "9" or "9.5"'),
  cert: text('Certification number on the holder'),
};
const FORMAT = jsonSchemaOutputFormat({
  type: 'object', additionalProperties: false, required: ['cards'],
  properties: { cards: { type: 'array', items: { type: 'object', additionalProperties: false, required: Object.keys(fields) as (keyof typeof fields)[], properties: fields } } },
} as const);

const SYSTEM = `You read sports cards from photos so they can be looked up in a card catalog.

Report what is printed on the card. A blank is better than a wrong detail, because blanks are checked by the owner and wrong details may be saved. Take the player's name from the text on the card, not from the person's appearance; if no name can be read, leave it empty.

You may use your knowledge of card designs to name the set, insert or year when they aren't written out. Set yearPrinted to false whenever the year comes from the design.

List each card that is clearly in view once, ignoring ones cut off at the edges. If there is no sports card, return an empty list.`;

export function claudeReader(apiKey: string, model: string, fetcher?: typeof fetch): Reader {
  const client = new Anthropic({ apiKey, timeout: 45_000, maxRetries: 1, ...(fetcher ? { fetch: fetcher } : {}) });
  return {
    async read(photos) {
      let r;
      try {
        r = await client.messages.parse({
          model, max_tokens: 8000, system: SYSTEM,
          output_config: { effort: 'low', format: FORMAT },
          messages: [{ role: 'user', content: [
            ...photos.map((p) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg' as const, data: p.toString('base64') } })),
            { type: 'text', text: photos.length > 1 ? 'These are the front and back of one card. Combine them into one entry.' : 'Read the card or cards in this photo.' },
          ] }],
        });
      } catch (e) {
        console.error(`Claude could not read a photo: ${(e as Error).message.slice(0, 300)}`);
        if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new ReaderError(502, 'Claude refused the API key. Check ANTHROPIC_API_KEY on the server.');
        if (e instanceof Anthropic.NotFoundError) throw new ReaderError(502, `Claude has no model called ${model}. Check CLAUDE_MODEL on the server.`);
        if (e instanceof Anthropic.RateLimitError) throw new ReaderError(429, 'Claude is limiting requests. Wait a moment and try again.');
        if (e instanceof Anthropic.APIConnectionError) throw new ReaderError(502, 'Claude could not be reached. Try again in a moment.');
        if (e instanceof Anthropic.APIError && /credit balance|billing/i.test(e.message)) throw new ReaderError(502, 'Your Claude account is out of credit. Add some in the Claude Console.');
        throw new ReaderError(502, 'Claude had a problem reading that photo. Try again.');
      }
      if (r.stop_reason !== 'end_turn' || !r.parsed_output) {
        console.error(`Claude gave no usable answer: ${r.stop_reason}`);
        throw new ReaderError(502, 'Claude could not read that photo. Try again.');
      }
      const cards = r.parsed_output.cards as CardRead[];
      console.log(`Read ${cards.length} card(s) with ${model}, ${r.usage.input_tokens} tokens in, ${r.usage.output_tokens} out${cards.map((c) => `\n  ${[c.player || '(no name)', c.year && (c.yearPrinted ? c.year : `${c.year}?`), c.set || c.brand, c.insert, c.number && `#${c.number}`, c.parallel].filter(Boolean).join(' | ')}`).join('')}`);
      return cards;
    },
  };
}
