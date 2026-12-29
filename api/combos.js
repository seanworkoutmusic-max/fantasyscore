// /api/combos?patterns=all|nba|nfl: what the recorded combos have in common, and how each kind has done.  /api/combos?who=key,key: those bettors' full records.  /api/combos: big NBA and NFL combos bought on Kalshi, saved by recorder/index.js (it runs on Railway).
import { view, people, patternView, KEYS } from "../lib/combos.js";
import { pipe, storeConfigured } from "../lib/store.js";

export const config = { maxDuration: 15 };
export default async function handler(req, res) {
  if (!storeConfigured()) return res.status(502).json({ error: "Redis isn't connected" });
  try {
    if (req.query?.who) {
      const keys = [...new Set(String(req.query.who).split(",").filter((k) => /^[0-9a-f]{16}$/.test(k)))].slice(0, 30); if (!keys.length) return res.status(400).json({ error: "Unknown bettor" });
      const [recs, state] = await pipe([["HMGET", KEYS.hist, ...keys], ["GET", KEYS.state]]);
      // Only read the whole shared list for bettors with bets from before records were kept.
      const whole = keys.every((k, i) => { try { const r = JSON.parse(recs[i]); return r.b.length >= Math.min(r.w.n, 80); } catch { return false; } }), [rows] = whole ? [[]] : await pipe([["LRANGE", KEYS.bets, "0", "-1"]]);
      res.setHeader("Cache-Control", "s-maxage=30");
      return res.status(200).json({ bettors: people(keys, recs, rows, state) });
    }
    if (req.query?.patterns) {
      const d = patternView(await pipe([["LRANGE", KEYS.bets, "0", "-1"], ["GET", KEYS.state], ["GET", KEYS.pats]]));
      res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
      return res.status(200).json(["all", "nba", "nfl"].includes(req.query.patterns) ? { since: d.since, list: d[req.query.patterns] } : { since: d.since, list: d.all });
    }
    const d = view(await pipe([["LRANGE", KEYS.bets, "-1500", "-1"], ["GET", KEYS.state], ["GET", KEYS.beat]]));
    res.setHeader("Cache-Control", "s-maxage=30");
    res.status(200).json(d);
  } catch (e) { res.status(502).json({ error: e.message }); }
}
