// Temporary: how the NFL touchdown parlay prices behave.
const am = (x) => Number(String(x).replace("+", ""));
export default async function handler(req, res) {
  const key = (process.env.ODDSBLAZE_API_KEY || "").trim(), clean = (s) => String(s).replaceAll(key, "***").replace(/\s+/g, " ").slice(0, 120), out = {};
  const get = async (book, market) => (await fetch(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: book, league: "nfl", live: "false", ...(market ? { market } : {}) })}`)).json();
  const price = async (book, ids) => { if (!ids.every(Boolean)) return "no id"; const p = await fetch(`https://${book}.sgp.oddsblaze.com/?${new URLSearchParams({ key })}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ids) }); const t = await p.text(); try { return JSON.parse(t).price ?? clean(t); } catch { return clean(p.status + t); } };
  await Promise.all(["betmgm", "draftkings", "fanduel", "caesars", "betrivers"].map(async (book) => {
    try {
      const d = await get(book), evs = (d.events || []).filter((e) => Date.parse(e.date) > Date.now() + 6e5 && (e.odds || []).length > 100);
      const e = evs[2], O = e.odds, r = { game: `${e.teams?.away?.name} @ ${e.teams?.home?.name}` };
      if (book === "betmgm") { r.markets = {}; for (const x of evs) for (const o of x.odds) if (!o.player) r.markets[o.market] = (r.markets[o.market] || 0) + 1; }
      const td = O.filter((o) => o.market === "Player Touchdowns" && o.player && o.selection?.line === 0.5).sort((a, b) => am(a.price) - am(b.price)).slice(2, 4);
      const tot = O.filter((o) => o.market === "Total Points" && o.selection?.side === "Over").sort((a, b) => a.selection.line - b.selection.line);
      const pick = [0, Math.floor(tot.length / 2), tot.length - 1].map((i) => tot[i]).filter(Boolean);
      r.rows = [];
      for (const p of td) {
        const tt = O.filter((o) => /Team Total Points$/.test(o.market) && !/Half|Quarter/.test(o.market) && o.selection?.side === "Over" && (o.selection.name === p.player.team?.name || /Home|Away/.test(o.market))).sort((a, b) => Math.abs(am(a.price) + 900) - Math.abs(am(b.price) + 900));
        const row = { player: p.player.name, td: p.price, sgp: clean(p.sgp), alone: await price(book, [p.sgp]) };
        for (const l of [...pick, ...(tt.length ? [tt[0], tt[tt.length - 1]] : [])]) row[`${l.market}: ${l.name} ${l.price}`] = await price(book, [p.sgp, l.sgp]);
        r.rows.push(row);
      }
      out[book] = r;
    } catch (e) { out[book] = clean(e.message); }
  }));
  res.setHeader("Cache-Control", "no-store"); res.status(200).json(out);
}
