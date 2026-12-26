// Temporary: how BetMGM prices a player prop with a near-certain total added.
const am = (x) => Number(String(x).replace("+", ""));
export default async function handler(req, res) {
  const key = (process.env.ODDSBLAZE_API_KEY || "").trim(), league = req.query?.league === "nfl" ? "nfl" : "nba", clean = (s) => String(s).replaceAll(key, "***").slice(0, 200);
  const prop = league === "nfl" ? "Player Touchdowns" : req.query?.dd ? "Player Double Double" : "Player Triple Double", tot = league === "nfl" ? "Total Points" : "Team Total Points";
  try {
    const d = await (await fetch(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: "betmgm", league, market: `${prop},${tot}`, live: "false" })}`)).json();
    const out = [], price = async (ids) => { const p = await fetch(`https://betmgm.sgp.oddsblaze.com/?${new URLSearchParams({ key })}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ids) }); const t = await p.text(); try { const j = JSON.parse(t); return j.price ?? clean(t); } catch { return clean(t); } };
    if (req.query?.legs) {
      const f = await (await fetch(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: "betmgm", league: "nba", market: "Player Points,Player Rebounds,Player Assists,Player Double Double,Player Triple Double,Team Total Points", live: "false" })}`)).json(), rows = [];
      for (const e of f.events || []) {
        const O = e.odds || [], by = {};
        for (const o of O) { const nm = o.player?.name; if (!nm) continue; const p = (by[nm] ||= { team: o.player.team?.name }); if (o.selection?.side === "Over" && (o.selection.line === 9.5 || (o.market === "Player Points" && [14.5, 19.5].includes(o.selection.line)))) p[o.market.slice(7, 10) + (o.selection.line === 9.5 ? "" : o.selection.line)] = o; if (/Double/.test(o.market) && o.selection?.side === "Yes") p[/Triple/.test(o.market) ? "TD" : "DD"] = o; }
        const tt = (t) => O.filter((o) => o.market === "Team Total Points" && o.selection?.side === "Over" && o.selection.name === t).sort((a, b) => am(a.price) - am(b.price))[0];
        for (const [nm, p] of Object.entries(by)) { const t = tt(p.team), pts = p.Poi || p["Poi14.5"] || p["Poi19.5"]; if (t) rows.push({ nm, t, DD: p.DD, TD: p.TD, legs: pts && p.Reb && p.Ass ? [pts, p.Reb, p.Ass] : null }); }
      }
      const out = [], q = async (label, base) => { const a = await price(base.map((o) => o.sgp)), b = await price([...base, label.t].map((o) => o.sgp)); return { legs: a, legs_plus_total: b }; };
      for (const r of rows.filter((r) => r.legs).slice(0, 7)) out.push({ player: r.nm, prop: r.TD?.price, total: `${r.t.name} ${r.t.price}`, ...(await q(r, r.legs)) });
      for (const r of rows.filter((r) => r.DD).sort((a, b) => (am(a.DD.price) < 0 ? 0 : am(a.DD.price)) - (am(b.DD.price) < 0 ? 0 : am(b.DD.price))).slice(0, 8)) out.push({ player: r.nm, dd_alone: r.DD.price, total: `${r.t.name} ${r.t.price}`, dd_plus_total: await price([r.DD.sgp, r.t.sgp]) });
      return res.status(200).json({ with_legs: rows.filter((r) => r.legs).length, dd: rows.filter((r) => r.DD).length, out });
    }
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
