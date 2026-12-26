// Temporary: how BetMGM prices a player prop with a near-certain total added.
const am = (x) => Number(String(x).replace("+", ""));
export default async function handler(req, res) {
  const key = (process.env.ODDSBLAZE_API_KEY || "").trim(), league = req.query?.league === "nfl" ? "nfl" : "nba", clean = (s) => String(s).replaceAll(key, "***").slice(0, 200);
  const prop = league === "nfl" ? "Player Touchdowns" : req.query?.dd ? "Player Double Double" : "Player Triple Double", tot = league === "nfl" ? "Total Points" : "Team Total Points";
  try {
    const d = await (await fetch(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: "betmgm", league, market: `${prop},${tot}`, live: "false" })}`)).json();
    const out = [], price = async (ids) => { const p = await fetch(`https://betmgm.sgp.oddsblaze.com/?${new URLSearchParams({ key })}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ids) }); const t = await p.text(); try { const j = JSON.parse(t); return j.price ?? clean(t); } catch { return clean(t); } };
    let n = 0, sample = null;
    for (const e of d.events || []) {
      const props = (e.odds || []).filter((o) => o.market === prop && (league === "nba" || o.selection?.line === 0.5 || o.selection?.line == null)), tots = (e.odds || []).filter((o) => o.market === tot);
      sample ||= { prop: props[0], tot: tots[0] };
      const over = tots.filter((o) => o.selection?.side === "Over" && am(o.price) <= -500).sort((a, b) => am(b.price) - am(a.price));
      const row = { game: `${e.teams?.away?.name} @ ${e.teams?.home?.name}`, props: props.length, lines: over.map((o) => `${o.selection.name} o${o.selection.line} ${o.price}`).slice(0, 14), tests: [] };
      for (const p of props.filter((o) => o.selection?.side !== "No" && o.selection?.side !== "Under").sort((a, b) => am(a.price) - am(b.price)).slice(0, 3)) {
        if (n >= 14) break;
        const mine = over.filter((o) => league === "nfl" || o.selection.name === p.player?.team?.name);
        for (const t of [mine.find((o) => am(o.price) <= -800), mine[mine.length - 1]].filter(Boolean)) { n++; row.tests.push({ player: p.player?.name || p.name, side: p.selection?.side, alone: p.price, with: `${t.selection.name} o${t.selection.line} ${t.price}`, parlay: p.sgp && t.sgp ? await price([p.sgp, t.sgp]) : "no sgp id" }); }
      }
      out.push(row);
    }
    if (sample) for (const s of Object.values(sample)) if (s?.sgp) s.sgp = "yes";
    res.setHeader("Cache-Control", "no-store"); res.status(200).json({ league, prop, sample, out });
  } catch (e) { res.status(200).json({ error: clean(e.message) }); }
}
