// /api/sgp-test?book=draftkings: asks OddsBlaze for a few simple parlays at one book and shows the raw answers, to find out why a book has no SGP prices.
import { teamCode } from "../lib/kalshi.js";
const BOOKS = ["draftkings", "fanduel", "betmgm", "fanatics", "thescore", "hard-rock", "betrivers", "caesars", "novig"];
export default async function handler(req, res) {
  const book = BOOKS.includes(req.query?.book) ? req.query.book : "draftkings", key = (process.env.ODDSBLAZE_API_KEY || "").trim();
  const clean = (s) => String(s).replaceAll(key, "***").slice(0, 300);
  try {
    const r = await fetch(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: book, league: "nba", market: "Moneyline,Total Points,Player Points,Player Rebounds,Player Assists", live: req.query?.live === "true" ? "true" : "false" })}`);
    if (!r.ok) return res.status(200).json({ book, feed: r.status });
    const evs = ((await r.json()).events || []).filter((e) => req.query?.live === "true" ? Date.parse(e.date) <= Date.now() : !e.live && Date.parse(e.date) > Date.now()).sort((a, b) => (b.odds?.length || 0) - (a.odds?.length || 0));
    const e = evs[0], odds = e?.odds || [], name = (o) => o.player?.name || o.selection?.name;
    const find = (m, f = () => true) => odds.find((o) => o.market === m && o.sgp && f(o));
    const main = (m, not) => find(m, (o) => o.main && o.selection?.side === "Over" && name(o) !== not);
    const pts = main("Player Points"), reb = main("Player Rebounds", name(pts || {})), ast = main("Player Assists", name(pts || {}));
    const tests = { "main points + main rebounds, two players": [pts, reb], "main points + main assists, two players": [pts, ast], "moneyline + total points": [find("Moneyline"), find("Total Points", (o) => o.main)] };
    const same = pts && find("Player Rebounds", (o) => name(o) === name(pts) && o.selection?.side === "Over");
    tests["points + rebounds, same player"] = [pts, same];
    const out = {};
    for (const [t, legs] of Object.entries(tests)) {
      if (!legs.every(Boolean)) { out[t] = "legs not listed"; continue; }
      const p = await fetch(`https://${book}.sgp.oddsblaze.com/?${new URLSearchParams({ key })}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(legs.map((o) => o.sgp)) });
      out[t] = { status: p.status, reply: clean(await p.text()), legs: legs.map((o) => `${name(o) || ""} ${o.market} ${o.selection?.side || ""} ${o.selection?.line ?? ""} ${o.price}`) };
    }
    const seen = {}; let dup = 0, noSgp = 0;
    for (const o of odds) { if (!o.sgp) noSgp++; const k = [o.market, name(o), o.selection?.side, o.selection?.line].join("|"); if (seen[k] && seen[k] !== o.sgp) dup++; seen[k] = o.sgp; }
    const lines = (m) => [...new Set(evs.flatMap((x) => x.odds || []).filter((o) => o.market === m && o.selection?.side === "Over").map((o) => o.selection.line))].sort((a, b) => a - b);
    const has = (m, l) => evs.flatMap((x) => x.odds || []).filter((o) => o.market === m && o.selection?.side === "Over" && Number(o.selection.line) === l).length;
    res.setHeader("Cache-Control", "s-maxage=20");
    res.status(200).json({ book, game: `${teamCode(e?.teams?.away?.name)} @ ${teamCode(e?.teams?.home?.name)}`, games: evs.length, tests: out, odds: odds.length, odds_without_sgp_id: noSgp, duplicate_lines_with_different_ids: dup, id_sample: pts ? { type: typeof pts.sgp, length: String(pts.sgp).length } : null,
      rebound_lines: lines("Player Rebounds"), assist_lines: lines("Player Assists"), players_with: { "4+ reb": has("Player Rebounds", 3.5), "6+ reb": has("Player Rebounds", 5.5), "4+ ast": has("Player Assists", 3.5), "6+ ast": has("Player Assists", 5.5) } });
  } catch (err) { res.status(200).json({ book, error: clean(err.message) }); }
}
