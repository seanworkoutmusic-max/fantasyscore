import { seriesMarkets } from "../lib/kalshi.js";
import { novigGet, listOf, loadKey } from "../lib/novig.js";
export const config = { maxDuration: 60 };
export default async function handler(req, res) {
  const lg = req.query?.league === "nba" ? "nba" : "nfl", L = lg.toUpperCase(), out = { kalshi: {}, novig: {}, poly: {} };
  const ser = ["1H", "2H", "1Q", "2Q", "3Q", "4Q"].flatMap((p) => ["WINNER", "SPREAD", "TOTAL", "TEAMTOTAL"].map((s) => p + s)).concat(["TEAMTOTAL", "TOTALTD", "TOTALFG", "FG", "TOTALTDS"]);
  for (let i = 0; i < ser.length; i += 5) await Promise.all(ser.slice(i, i + 5).map(async (s) => { try { const m = await seriesMarkets(`KX${L}${s}`, fetch, null); if (m.length) out.kalshi[s] = [m.length, m[0].ticker, m[0].yes_sub_title, m[0].floor_strike, m[0].title]; } catch (e) { out.kalshi[s] = "err"; } }));
  try {
    const key = loadKey(), t = listOf(await novigGet("/v3/types/markets", {}, { key })).map((x) => (typeof x === "string" ? x : x.name || x.marketType || x.id || x.key)).filter((x) => /1H|2H|HALF|QUART|\dQ|Q\d|TEAM|FIELD_GOAL|TOUCHDOWN|MONEY|SPREAD|TOTAL/i.test(x));
    out.types = t;
    for (const m of t.filter((x) => /(MONEY|SPREAD|TOTAL)/.test(x)).slice(0, 40)) { const l = listOf(await novigGet("/v3/catalog/markets", { league: L, marketType: m, limit: 3 }, { key })); if (l.length) out.novig[m] = { d: l[0].description, strike: l[0].strike, o: l[0].outcomes?.map((o) => [o.side, o.name]) }; }
  } catch (e) { out.novigErr = String(e.message).slice(0, 80); }
  try { const e = (await (await fetch(`https://gateway.polymarket.us/v1/events/slug/${req.query.slug}`)).json()).event; for (const m of e.markets) { const t = m.sportsMarketType; if (/player|full_game_(winner|spread|total)$/.test(t)) continue; const x = (out.poly[t] ||= { n: 0, ex: [m.title, m.line, (m.marketSides || []).find((s) => s.long)?.team?.name, m.slug] }); x.n++; } } catch { /* */ }
  res.status(200).json(out);
}
