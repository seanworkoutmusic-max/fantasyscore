# PrizePicks Fantasy Score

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

## Tracker (optional)

The Tracker tab saves every pick you send to PrizePicks and grades it from ESPN box scores.

1. In the Vercel project: **Storage → Create Database → Upstash (Redis) → free plan**, connect it to this project (it adds `KV_REST_API_URL` and `KV_REST_API_TOKEN`).
2. Recommended: add `TRACKER_KEY` = any password, so only you can add or delete picks. The site asks for it once per device.
3. Redeploy.

## Files

- `index.html` – the page
- `api/board.js` – serverless endpoint `/api/board` (keeps the API key on the server)
- `lib/model.js` – projection math (tunable assumptions at the top)
- `lib/sources.js` – OddsBlaze + PrizePicks fetching
- `api/dd.js`, `lib/dd.js` – PrizePicks DD tab (prizepicksapi.com)
- `api/picks.js`, `lib/store.js`, `lib/grade.js` – tracker storage and ESPN grading
- `test/` – `npm test`
