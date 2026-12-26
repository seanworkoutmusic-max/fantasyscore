// Temporary: which books price an NFL touchdown + team total parlay.
const am = (x) => Number(String(x).replace("+", ""));
export default async function handler(req, res) {
  const key = (process.env.ODDSBLAZE_API_KEY || "").trim(), clean = (s) => String(s).replaceAll(key, "***").slice(0, 140), out = {};
  await Promise.all(["draftkings", "fanduel", "thescore", "betmgm"].map(async (book) => {
    try {
      const d = await (await fetch(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: book, league: "nfl", market: "Player Touchdowns,Team Total Points,Total Points,Point Spread", live: "false" })}`)).json();
      const evs = (d.events || []).filter((e) => Date.parse(e.date) > Date.now()), rows = [];
      const price = async (ids) => { if (!ids.every(Boolean)) return "no id"; const p = await fetch(`https://${book}.sgp.oddsblaze.com/?${new URLSearchParams({ key })}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ids) }); const t = await p.text(); try { return JSON.parse(t).price ?? clean(p.status + t); } catch { return clean(p.status + t); } };
      const best = (os) => os.filter((o) => am(o.price) < 0).sort((a, b) => am(a.price) - am(b.price))[0];
      for (const e of evs.slice(1, 3)) {
        const O = e.odds || [], td = O.filter((o) => o.market === "Player Touchdowns" && o.player && (o.selection?.line === 0.5 || o.selection?.side === "Yes")).sort((a, b) => am(a.price) - am(b.price)).slice(3, 5);
        for (const p of td) {
          const team = p.player.team?.name;
          const legs = { team_total: O.filter((o) => o.market === "Team Total Points" && o.selection?.side === "Over" && o.selection.name === team).sort((a, b) => Math.abs(am(a.price) + 900) - Math.abs(am(b.price) + 900))[0], game_total: best(O.filter((o) => o.market === "Total Points" && o.selection?.side === "Over")), spread: best(O.filter((o) => o.market === "Point Spread" && o.selection?.name === team)) };
          const r = { player: p.player.name, team, td: p.price, side: p.selection.side };
          for (const [k, l] of Object.entries(legs)) if (l && (book === "betmgm" || k === "team_total")) r[k] = { leg: `${l.name} ${l.price}`, parlay: await price([p.sgp, l.sgp]) };
          rows.push(r);
        }
      }
      out[book] = { games: evs.length, rows };
    } catch (e) { out[book] = clean(e.message); }
  }));
  res.setHeader("Cache-Control", "no-store"); res.status(200).json(out);
}
