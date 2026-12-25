// Temporary: sample shapes of game lines and NFL props at each source. Public market data only.
import { novigGet, listOf } from "../lib/novig.js";
export const config = { maxDuration: 60 };
const K = "https://api.elections.kalshi.com/trade-api/v2/markets?";
export default async function handler(req, res) {
  const league = req.query?.league === "nba" ? "nba" : "nfl", N = league.toUpperCase(), out = { book: {}, novig: {}, kalshi: {} };
  if (req.query?.pm) { const types = {}, r = await fetch(`https://gateway.polymarket.us/v1/events/slug/${encodeURIComponent(req.query.pm)}`), ev = (await r.json()).event;
    for (const m of ev?.markets || []) { const t = (types[m.sportsMarketType] ||= { n: 0, s: [] }); t.n++; if (t.s.length < 2 && !/half|quarter|1h|1q/.test(m.sportsMarketType || "")) t.s.push([m.slug, m.title, m.question, m.line, m.metadata?.playerName, m.bestBidQuote?.value, m.bestAskQuote?.value, m.closed, (m.marketSides || []).map((x) => [x.description, x.long, x.team?.name || x.team?.abbreviation, x.quote?.value ?? x.quote])]); }
    const { markets, ...rest } = ev || {}; return res.status(200).json({ status: r.status, types, live: rest.live, state: rest.gameStatus ?? rest.eventState, keys: Object.keys(rest) }); }
  try {
    const r = await fetch(`https://odds.oddsblaze.com/?${new URLSearchParams({ key: (process.env.ODDSBLAZE_API_KEY || "").trim(), sportsbook: req.query?.book || "fanduel", league, market: "Moneyline,Point Spread,Total Points,Player Touchdowns", live: "false" })}`);
    const d = await r.json(), e = (d.events || [])[0];
    out.event = { ...e, odds: undefined };
    for (const m of ["Moneyline", "Point Spread", "Total Points", "Player Touchdowns"]) out.book[m] = (e?.odds || []).filter((o) => o.market === m).slice(0, 2).map(({ links, sgp, ...o }) => o);
  } catch { out.book = "failed"; }
  try {
    for (const t of ["MONEY", "SPREAD", "TOTAL", ...(league === "nfl" ? ["RECEIVING_YARDS", "RECEPTIONS", "TOUCHDOWNS", "ANYTIME_TOUCHDOWN_SCORER", "PASSING_TOUCHDOWNS", "RUSHING_YARDS"] : ["POINTS"])]) { const l = listOf(await novigGet("/v3/catalog/markets", { league: N, marketType: t, limit: 200 })); out.novig[t] = { n: l.length, sample: l[0] || null }; }
  } catch (e) { out.novig.error = e.message; }
  const names = league === "nfl" ? ["GAME", "SPREAD", "TOTAL", "RECYDS", "REC", "RSHYDS", "PASSYDS", "PASSTDS", "PASSATT", "PASSCOMP", "RSHATT", "TD", "ANYTD", "2TD"] : ["GAME", "SPREAD", "TOTAL", "PTS"];
  for (const s of names) try { const d = await (await fetch(K + new URLSearchParams({ series_ticker: `KX${N}${s}`, status: "open", limit: "200" }))).json(), l = d.markets || [], pick = ({ rules_primary, rules_secondary, ...m }) => ({ ...Object.fromEntries(Object.entries(m).filter(([k]) => /ticker|title|strike|bid|ask|size|status|expected|occurrence/.test(k))), rules: String(rules_primary).slice(0, 260), rules2: String(rules_secondary).slice(0, 500) }); out.kalshi[s] = { n: l.length, sample: l[0] ? pick(l[0]) : null, tickers: [...new Set(l.map((m) => m.event_ticker))].slice(0, 20) }; } catch { out.kalshi[s] = "failed"; }
  res.setHeader("Cache-Control", "s-maxage=30"); res.status(200).json(out);
}
