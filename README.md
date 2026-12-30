# +EV Terminal

## Novig key

Smart Money, Arbitrage, the Odds Screen and the Parlay Builder read prices from the **Novig** exchange with your own Novig API key.

Setup in Vercel (**Settings → Environment Variables**), then redeploy:

- `NOVIG_KEY_ID` = the key ID shown next to your key in your Novig profile
- `NOVIG_PRIVATE_KEY` = the full contents of the `.pem` file Novig downloaded (including the BEGIN/END lines)
- Optional: `NOVIG_HOST` (default `https://api.novig.com`)


## Kalshi SGP Scanner (`#scanner`)

NBA triple-double combos (10+ points, rebounds and assists) on Kalshi, compared with the same-game parlay price for the same legs at DraftKings, FanDuel, BetMGM and Fanatics (OddsBlaze). Sorted by EV after Kalshi's taker fee.

- `ODDSBLAZE_API_KEY` = same key as above; the plan must include SGP prices
- `KALSHI_API_KEY_ID` and `KALSHI_PRIVATE_KEY` = from Kalshi → Account → API keys (paste the whole key file, including the BEGIN/END lines)
- Optional: `SGP_PER_MIN` (default 29; OddsBlaze's $299 plan allows 30), `KALSHI_QUOTE_DOLLARS` (default 10)

Kalshi combos have no standing price, so each scan asks market makers for a quote and then cancels the request. The code never accepts a quote or places an order. Scans are shared by everyone who opens the page within a minute.

Books only post one side of an SGP, so the vig is an assumption you pick on the page (default 15%).

### Smart Money tab (`#smart`)

Tap a play to open every place's Over and Under (`board` on each row; a place without the line shows its closest one, in yellow). The History graph on other tabs (`api/history.js`) reads Kalshi's one-minute candles, and for sportsbooks prices this site saves to the tracker's Redis whenever Smart Money refreshes (`lib/oddslog.js`, kept 30 hours). OddsBlaze's own line history is used instead if the plan includes it.

NBA and NFL player props where a sportsbook pays more than open orders on Kalshi, Polymarket US and Novig are asking for. Code: `lib/smart.js`, served by `api/smart.js` (`?league=nba|nfl`, `&live=1` for games in progress). NFL reads the same odds as the Arbitrage page (`gather` in `lib/arbs.js`), and its graph uses the odds screen's saved prices.

### Arbitrage tab (`#arbs`)

NBA and NFL player props, moneylines, spreads and totals where both sides at two places cost less than they pay, pregame and live (`&live=1`). Covers eight sportsbooks (OddsBlaze), Kalshi, Polymarket US and Novig, with exchange taker fees included. Different lines count when every result is covered. Code: `lib/arbs.js`, `api/arbs.js`. It never places a bet.

### Parlay Builder tab (`#builder`)

Pick any player lines and price the same parlay at Kalshi, Polymarket US, Novig and every OddsBlaze book. Code: `lib/builder.js`, served by `api/builder.js`. Novig prices come from its public parlay quote endpoint. Live mode (`?live=1`) uses in-game lines plus ESPN box scores (`lib/live.js`), and leaves legs that already hit out of the price. Nothing here places a bet.

### Fanatics SGP tab (`#boost`)

Fanatics parlays with an R+A leg that the other legs already guarantee (10+ reb and 10+ ast means 20+ R+A), compared with the same bet at Kalshi, Polymarket US, BetMGM and BetRivers. Code: `lib/boost.js`, served by `api/scanner.js?venue=fanatics`.

### EV tab (`/ev`, Fanatics only for now)

NBA and NFL player props where Fanatics beats every other book on the same line, compared with seven books from OddsBlaze. Doesn't use SGP requests. Code: `api/outliers.js`, `lib/outliers.js`.

Live mode (`?live=1`) checks games in progress every 6 seconds (`liveOutliers`), counts slightly harder lines at other books, and uses ESPN box scores (`lib/live.js`) to drop bets that already hit. It asks for no odds when no game is on.

Combos (dropdown, both scanners): triple-double, double-double (10+ pts & 10+ reb), 6+ reb & 6+ ast, 4+ reb & 4+ ast. The reb + ast scans price up to 45 players and skip near-locks and longshots. `&live=1` scans games in progress: legs the player already has are dropped, and up to 14 players are priced, each player's odds together.

### Polymarket US tab (`#polymarket`)

The same scan against Polymarket US combos. Add `POLYMARKET_KEY_ID` and `POLYMARKET_SECRET_KEY` from polymarket.us/developer. It also only asks for quotes and cancels. Optional: `POLYMARKET_QUOTE_DOLLARS` (default 10). Limits: 1 combo or quote request a second, 1,000 new combos a week.

Code: `api/scanner.js`, `lib/scanner.js`, `lib/kalshi.js`, `lib/polymarket.js`, `lib/sgp.js`.

The Fantasy Score board is on the **Board** tab (`#board`).

Finds the biggest edges on PrizePicks **Fantasy Score** lines (NFL and NBA) by projecting each player's fantasy points from sportsbook props.

- **NBA:** points, rebounds, assists, steals, blocks and turnovers, scored 1 / 1.2 / 1.5 / 3 / 3 / −1. `/api/board?sport=nba`.

- **Sportsbook side (OddsBlaze):** receptions, receiving / rushing / passing yards, passing TDs, interceptions and anytime TD from DraftKings, FanDuel, BetMGM, Caesars, Fanatics and Hard Rock. Each book's main line is devigged, turned into an expected stat, and the books are averaged.
- **PrizePicks side:** standard Fantasy Score lines (no goblins/demons) from the PrizePicks board. If PrizePicks blocks the server (it does on Vercel), it uses SportsGameOdds' PrizePicks feed, then OddsBlaze's.
- **Scoring:** 1 per reception, 0.1 per rush/rec yard, 0.04 per pass yard, 4 per pass TD, 6 per rush/rec TD, −1 per INT.

## Deploy on Vercel (free)

1. Sign in at vercel.com with GitHub.
2. **Add New → Project**, pick this repo, click **Deploy** (no build settings needed).
3. In the project: **Settings → Environment Variables**, add `ODDSBLAZE_API_KEY` = your key, then **Deployments → ⋯ → Redeploy**.

Recommended: `SPORTSGAMEODDS_API_KEY` — PrizePicks blocks requests from Vercel's servers, so the PrizePicks lines come from SportsGameOdds (same key Comboscanner uses).

Optional: `BOOKS` = comma-separated OddsBlaze sportsbook ids to use (default `draftkings,fanduel,betmgm,caesars,fanatics,hard-rock`).

## PrizePicks DD tab (optional)

Lists every NBA player with a PrizePicks Double-Double line and the two 3-leg stacks: DD + Assists o9.5 + Pts+Asts o19.5, or DD + Rebounds o9.5 + Pts+Rebs o19.5, each with a one-click link that loads all three picks on PrizePicks. Demons and goblins are labeled.

1. Get a free key at prizepicksapi.com (100 credits a month).
2. In Vercel: **Settings → Environment Variables**, add `PRIZEPICKSAPI_KEY` = your key, then redeploy.

Each refresh makes 5 calls (one per stat) and costs a few credits, so results are cached for 10 minutes and shared by every visitor.

## Tracker (removed from the page)

The Tracker tab was removed from the site; the API below still exists. It saved every pick you send to PrizePicks and grades it from ESPN box scores.

1. In the Vercel project: **Storage → Create Database → Upstash (Redis) → free plan**, connect it to this project (it adds `KV_REST_API_URL` and `KV_REST_API_TOKEN`).
2. Recommended: add `TRACKER_KEY` = any password, so only you can add or delete picks. The site asks for it once per device.
3. Redeploy.

## Files

- `index.html` – the page
- `api/board.js` – serverless endpoint `/api/board` (keeps the API key on the server)
- `lib/model.js` – projection math (tunable assumptions at the top)
- `lib/sources.js` – OddsBlaze + PrizePicks fetching
- `lib/mgm.js` – BetMGM scanner: NBA double-double or triple-double + safest team total, NFL touchdown + safest game total, NFL touchdown + team total (OddsBlaze has no BetMGM NFL team totals, so BetMGM's price is estimated until you type in the real one), against Kalshi, Novig and other books
- `api/faces.js` – player photo ids for Sharp Combos
- `lib/combos.js`, `api/combos.js`, `recorder/index.js` – Sharp Combos (below)
- `api/novig.js`, `lib/novig.js` – DD Odds tab: Novig double-double prices and Novig's price for a parlay of them
- `api/dd.js`, `lib/dd.js` – PrizePicks DD tab (hidden; prizepicksapi.com)
- `api/picks.js`, `lib/store.js`, `lib/grade.js` – tracker storage and ESPN grading
- `test/` – `npm test`

## Fantasy Rankings tab (`/fantasy-rankings`)

`lib/fantasy.js`, `api/fantasy.js`: sportsbook team totals, game totals and QB/RB/WR/TE/FLEX/K projections for each NFL week with lines up. Projections come from sportsbook props; a stat nobody has posted is estimated and shown in gray. Defenses (`lib/defense.js`) are the other team's team total run through Yahoo's points-allowed tiers, plus sacks, takeaways and return TDs from both teams' ESPN season rates pulled toward the league average (cached 12 hours in `fs:fan:dst`); My Matchup uses the same number. Each week is saved in Redis (`fs:fan:<season>w<week>`) so games that kicked off stay listed. The alerts timer refreshes it every 3 hours.

Rankings also read PrizePicks lines from OddsBlaze's `prizepicks` feed (`parsePicks`): its standard lines are used first, with sportsbook averages filling in the rest, and a posted Fantasy Score line is the player's points.

## My Matchup tab (`/matchup`)

A fantasy matchup, projected from the Week Rankings data and scored live by `lib/matchup.js` (ESPN box scores, Yahoo's default scoring), served by `api/matchup.js`. Lineups come from text copied off a Yahoo matchup page, sent by a bookmark in the address (`#sync=`, with the team pictures' addresses) or pasted, and stay in the browser (`my-matchups`). The bookmark also works on one team's page: `muPlace` puts it against your own team, and a third team sent after a week has begun becomes next week's opponent. League pictures are kept in `mu-pics`. The win chance graph uses `lib/weeklog.js`: the Railway recorder saves every player's projection hourly (from `/api/fantasy`) and his live points every 2 minutes during games in `fs:wl:<week>`, and the page replays that for the lineups on screen (`/api/matchup?...&log=1`). Yahoo only opens its API to approved apps (https://sports.yahoo.com/developer/access/), so there's no Yahoo sign-in.

## Game Projections tab (`/game-projections`)

Box scores for each NFL game, from the same `/api/fantasy` data. "Simulate" makes up one possible final in the browser: every touchdown and field goal in the box score adds up to the score, and catches add up to the quarterback's passing line. Targets, YAC, longest play and fumbles lost aren't posted by books, so they come from typical rates.

## Sharp Combos tab (`/sharp-combos`)

Big NBA and NFL combos bought on Kalshi ($500+ staked; bettor records also count $250+, or $5,000+ to win), who bought them, and how sportsbook odds on the legs moved 30 minutes later. Kalshi's feed is too busy for Vercel, so `recorder/index.js` runs all day on Railway and saves to this site's Redis. It never requests a quote or places an order.

Railway: **New → GitHub Repo → this repo** (`railway.json` sets the start command), then add `KALSHI_API_KEY_ID`, `KALSHI_PRIVATE_KEY`, `KV_REST_API_URL`, `KV_REST_API_TOKEN` and `ODDSBLAZE_API_KEY` with the same values as Vercel. Without the last one everything works except Move. Optional: `COMBO_MIN_DOLLARS`, `COMBO_MIN_WIN`, `COMBO_SHOW_DOLLARS`. Run only one copy.

"Check edge" (NBA player combos) prices the combo again through `api/builder.js`: Kalshi's live quote against the books' own SGP prices with 15% vig taken out. It uses OddsBlaze SGP requests, so it only runs when tapped.

Every bettor has a permanent record in the `fs:combo:hist` hash (totals and the last 80 combos, forgotten after 60 days without a bet), read by `/api/combos?who=`. Following is saved in the browser.

**Move** (`lib/booklines.js`) never uses Kalshi's prices. While a bet is being followed, the recorder reads the 8 books' pregame odds every 3 minutes, takes the vig out, and compares each leg's median at the first look after the bet with 30 minutes later (or the last look before tip-off), using only books that had it both times. Every leg needs 2+ books, so live bets, halves and double-doubles have no Move. It's saved as `f` on each bet and `fm`/`fs`/`fss` in bettor totals; the older `d` and `m`/`ms`/`mss` came from Kalshi's prices and are no longer read.

**Patterns** (`lib/patterns.js`, `/api/combos?patterns=all|nba|nfl`) groups combos by how their legs are linked and compares how often each kind won with what its prices said. The recorder keeps the running results in `fs:combo:pats`, one entry per combo. Tags only show after a week of results.

Bettors are Kalshi's anonymous codes. "Sharp" means 10+ checked bets whose legs gained 2%+ at the sportsbooks on average, by more than luck usually explains.

## Play menu, slip and odds history

Tapping any play on EV, Arbitrage, the Odds Screen or an SGP scanner opens one menu: Slip, History, Screen and Hide.

- **Slip** and **hidden plays** are kept in the browser (`play-slip`, `hidden-plays`). The slip multiplies each place's current odds and takes fair odds from places posting both sides.
- **History** (`/api/history?bet=...`) reads prices saved by `lib/linelog.js` (every 10 minutes before games, 2 minutes live, while the Odds or Arbitrage page is open anywhere; lines at 3+ places; kept 36 hours) plus Kalshi's candles.

### Discord alerts (`/api/alerts`)
NFL only for now: `ALERT_LEAGUES` in `lib/alerts.js` picks the leagues, and `PAUSED` turns everything off.

Pings a Discord channel when a pregame Fanatics bet is worth 40%+ EV against 3 or more books. Set `DISCORD_WEBHOOK_URL` in Vercel (never in this repo: it's public), and optionally `ALERT_PREGAME_MIN_EV` (percent) and `DISCORD_PING` (`everyone`, `here`, a role ID or `none`). Something has to open `/api/alerts` every minute, such as a free cron-job.org job. Odds are read every 15 minutes (hourly from 2 to 9 AM ET), and again a minute later when a new bet shows up, since a bet must be in two reads before it pings. Each prop pings once, and again only if its EV climbs 10 points. There are no live alerts.
