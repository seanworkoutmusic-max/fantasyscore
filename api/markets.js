// Lists the market names OddsBlaze returns for a book + league (to match names exactly).
// GET /api/markets?league=nba&book=prizepicks
export default async function handler(req, res) {
  try {
    const u = new URL(req.url || "/", "http://x").searchParams;
    const get = (k, d) => req.query?.[k] ?? u.get(k) ?? d;
    const league = String(get("league", "nba")).toLowerCase(), book = String(get("book", "draftkings")).toLowerCase();
    const r = await fetch(`https://odds.oddsblaze.com/?${new URLSearchParams({ key: (process.env.ODDSBLAZE_API_KEY || "").trim(), sportsbook: book, league, live: get("live", "false") === "true" ? "true" : "false" })}`);
    if (!r.ok) return res.status(200).json({ book, league, status: r.status, markets: {} });
    const d = await r.json();
    const markets = {}, want = get("sample", null), picks = []; // &sample=1st Half Moneyline shows a few of that market's bets
    let sample = null, links = null;
    for (const e of d.events || []) for (const o of e.odds || []) {
      markets[o.market] = (markets[o.market] || 0) + 1;
      links ||= o.links || null;
      if (want && o.market === want && picks.length < 8) picks.push({ home: e.teams?.home?.name, selection: o.selection, player: o.player?.name, price: o.price });
      if (!sample && /fantasy/i.test(o.market || "")) sample = o;
    }
    res.setHeader("Cache-Control", "s-maxage=30");
    if (want) return res.status(200).json({ book, league, want, picks });
    const games = (d.events || []).map((e) => ({ away: e.teams?.away?.name, home: e.teams?.home?.name, live: e.live, date: e.date, odds: (e.odds || []).length, reb: (e.odds || []).filter((o) => o.market === "Player Rebounds").length }));
    const ex = (d.events || []).flatMap((e) => e.odds || []).find((o) => o.market === "Player Rebounds");
    res.status(200).json({ book, league, status: 200, games, rebound_sample: ex || null, events: (d.events || []).length, link_sample: links, markets, fantasy_sample: sample });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
