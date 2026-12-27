# Collectron

Hold a sports card up to your phone and it's read by [Claude](https://platform.claude.com), matched in [CardSight AI](https://cardsight.ai)'s catalog, given an estimated value, and added to your collection. Export to Excel, CSV or JSON.

- **Sure matches are added by themselves**, with Undo. If the card or its parallel is uncertain, the app asks. **Scan the back** reads both sides together, which usually settles the year and number.
- **Another copy** of a plain card raises its quantity. Graded and numbered cards always get their own entry.
- **Each person has their own collection**, tied to the email they sign in with.
- **Front and back photos** can be kept for every card.
- **Manual Search** finds a card by name when there's nothing to scan. Card details from CardSight can't be typed over. If a search doesn't have the card, **Add it myself** lets you type it in.

## Run it with Docker

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) a free CardSight API key, and a [Claude Console](https://platform.claude.com) API key (paid per scan, separate from a Claude app subscription).

1. Get the code:

   ```bash
   git clone https://github.com/jpuglisiclark/Collectron.git
   ```

2. In the `Collectron` folder, copy `.env.example` to `.env` and paste your keys after `ANTHROPIC_API_KEY=` and `CARDSIGHT_API_KEY=`.
3. Start it:

   ```bash
   docker compose up -d --build
   ```

4. Open http://localhost:3002.

It restarts with Docker. Your collection is in the `cards-data` volume and survives updates. **`docker compose down -v` deletes it**; plain `docker compose down` doesn't.

| To | Run |
|---|---|
| See what it's doing | `docker compose logs -f` |
| Apply changes to `.env` | `docker compose up -d` |
| Update to the latest version | `git pull`, then `docker compose up -d --build` |
| See which Topps sets can be scanned | `docker compose exec cards node --import tsx server/coverage.ts 1973 2014` |
| See whether a set can be scanned | `docker compose exec cards node --import tsx server/check.ts "2024 topps now"` |
| Back up to the current folder | `docker compose stop`, `docker compose cp cards:/data ./backup`, `docker compose start` |

## Estimated values

The first of these that has anything to go on is used, and the app says which:

1. The middle price of at least three auction sales in the last year.
2. Fewer or older auction sales, held down to the cheaper asking prices if those are lower.
3. The cheaper end of recent asking prices.
4. The same again from listings whose title names the card, then from what's for sale now.

Lots, reprints and sealed products are ignored. Values for ungraded cards don't account for your copy's condition.

## Use it on your phone

The live camera only works over **https**, so the phone needs a real address. If Cloudflare Tunnel already runs on this computer for another site, reuse it:

1. **Turn on sign-in first.** In Cloudflare Zero Trust → Access → Applications, add a Self-hosted application for the new address (e.g. `cards.yourdomain.com`) and allow the emails you want.
2. Copy that application's **AUD tag** into `.env` as `CF_ACCESS_AUD`, and set `CF_ACCESS_TEAM_DOMAIN` (`yourteam.cloudflareaccess.com`). Every application has its own AUD tag.
3. Run `docker compose up -d` and check that `docker compose logs` says `Sign-in: Cloudflare Access`.
4. In Networks → Tunnels, add a public hostname for the address, pointing to `http://localhost:3002`. If `cloudflared` itself runs in Docker, use `http://host.docker.internal:3002` instead.
5. Open the address on your iPhone. Share → **Add to Home Screen** makes it open like an app.

Without sign-in, everyone who can reach the site shares one collection and spends your CardSight plan.

## Scanning and what it costs

Each photo goes to Claude, which reports the player, year, set and number it can read. The app then searches CardSight for that card. It's added by itself only when one card fits everything that was read, including a printed year or a card number; otherwise you choose. If CardSight has nothing, the typed-in form opens with the details filled in.

- **Your card photos are sent to Anthropic** to be read. They aren't sent to CardSight.
- `docker compose logs` shows what was read from each photo and how many tokens it used. Set a monthly spend limit in the Claude Console.
- With **Scan by itself** on, every new view in front of the camera is a paid read, even with no card in it.
- Change `CLAUDE_MODEL` in `.env` for a more capable, more expensive model.
- Without `ANTHROPIC_API_KEY`, CardSight's own scanner is used instead.

## CardSight lookups

A scan is usually one lookup, and up to three when the card is hard to find, plus one for its versions if it looks like a parallel. A search or list of versions is one. A price is usually one more, and up to three for cards that rarely sell. Prices are remembered for a day. Turn off **Look up prices** in the scanner to make the plan last longer. The site stops at `CARDSIGHT_MONTHLY_CALLS` so a paid plan can't run into overage; it counts by calendar month (UTC), which may not match your billing date.

**If you use CardSight's own scanner,** leave the scanner on **Any sport**. With one sport chosen, a card that isn't found is looked up again across all sports, which costs a second lookup. `docker compose logs` shows a line for each card that wasn't recognized, and the set check above shows whether CardSight can scan its set at all.

CardSight's terms don't allow copying its catalog into your own database. This app stores only cards you add, and never downloads set lists or CardSight's images; the pictures are your own photos.

## Develop

Requires Node 22.13+.

```bash
npm install
npm run dev        # site on :5173, API on :3002, settings from .env
npm test
npm run typecheck
```

- `server/`: Express + SQLite. `reader.ts` is the only file that talks to Claude, and `cardsight.ts` the only one that talks to CardSight. `match.ts` decides which catalog card fits.
- `client/`: React + Vite. `steady.ts` decides when the camera takes a picture.
- `shared/`: types and the export formats.
