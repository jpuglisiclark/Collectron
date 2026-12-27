# Collectron

Hold a sports card up to your phone and it's identified by [CardSight AI](https://cardsight.ai), given an estimated value, and added to your collection. Export to Excel, CSV or JSON.

- **Sure matches are added by themselves**, with Undo. If the card or its parallel is uncertain, the app asks.
- **Another copy** of a plain card raises its quantity. Graded and numbered cards always get their own entry.
- **Each person has their own collection**, tied to the email they sign in with.
- **Front and back photos** can be kept for every card. The back photo isn't sent to CardSight.
- **Manual Search** finds a card by name when there's nothing to scan. Card details always come from CardSight and can't be typed over.

## Run it with Docker

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) and a free CardSight API key.

1. Get the code:

   ```bash
   git clone https://github.com/jpuglisiclark/Collectron.git
   ```

2. In the `Collectron` folder, copy `.env.example` to `.env` and paste your key after `CARDSIGHT_API_KEY=`.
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
| Back up to the current folder | `docker compose stop`, `docker compose cp cards:/data ./backup`, `docker compose start` |

## Estimated values

The first of these that has anything to go on is used, and the app says which:

1. The middle price of at least three auction sales in the last year.
2. Fewer or older auction sales, held down to the cheaper asking prices if those are lower.
3. The cheaper end of recent asking prices.
4. With **Search wider**: listings whose title names the card, then what's for sale now.

Lots, reprints and sealed products are ignored. Values for ungraded cards don't account for your copy's condition.

## Use it on your phone

The live camera only works over **https**, so the phone needs a real address. If Cloudflare Tunnel already runs on this computer for another site, reuse it:

1. **Turn on sign-in first.** In Cloudflare Zero Trust → Access → Applications, add a Self-hosted application for the new address (e.g. `cards.yourdomain.com`) and allow the emails you want.
2. Copy that application's **AUD tag** into `.env` as `CF_ACCESS_AUD`, and set `CF_ACCESS_TEAM_DOMAIN` (`yourteam.cloudflareaccess.com`). Every application has its own AUD tag.
3. Run `docker compose up -d` and check that `docker compose logs` says `Sign-in: Cloudflare Access`.
4. In Networks → Tunnels, add a public hostname for the address, pointing to `http://localhost:3002`. If `cloudflared` itself runs in Docker, use `http://host.docker.internal:3002` instead.
5. Open the address on your iPhone. Share → **Add to Home Screen** makes it open like an app.

Without sign-in, everyone who can reach the site shares one collection and spends your CardSight plan.

## CardSight lookups

Each scan, search or list of versions is one lookup. Prices are fetched for up to 100 cards at a time, which takes one lookup, or two if some are parallels or graded. That happens when you open the Collection tab, after 30 seconds without a new scan, or once 50 cards are waiting. A price on its own (**Update price** in a card) is one lookup, and **Search wider**, offered when that finds nothing, is up to two. Answers are remembered for a day.

Turn off **Look up prices** in the scanner to choose the moment yourself with **Get prices** in the Collection tab. The site stops at `CARDSIGHT_MONTHLY_CALLS`, counted by calendar month (UTC), which may not match your billing date. The number of lookups left is that limit minus the usage CardSight reports for your account, across all your keys. The site checks that figure when it starts and then at most every ten minutes while lookups are being made, and counts for itself in between. If CardSight can't be asked, the label says "About".

CardSight's terms don't allow copying its catalog into your own database. This app stores only cards you add, and never downloads set lists or CardSight's images; the pictures are your own photos.

## Develop

Requires Node 22.13+.

```bash
npm install
npm run dev        # site on :5173, API on :3002, settings from .env
npm test
npm run typecheck
```

- `server/`: Express + SQLite. `cardsight.ts` is the only file that talks to CardSight.
- `client/`: React + Vite. `steady.ts` decides when the camera takes a picture.
- `shared/`: types and the export formats.
