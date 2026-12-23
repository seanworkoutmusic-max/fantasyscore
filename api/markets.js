// Lists the market names OddsBlaze returns for a book + league (to match names exactly).
// GET /api/markets?league=nba&book=prizepicks
export default async function handler(req, res) {
  try {
    const u = new URL(req.url || "/", "http://x").searchParams;
    const get = (k, d) => req.query?.[k] ?? u.get(k) ?? d;
    const league = String(get("league", "nba")).toLowerCase(), book = String(get("book", "draftkings")).toLowerCase();
    const r = await fetch(`https://odds.oddsblaze.com/?${new URLSearchParams({ key: (process.env.ODDSBLAZE_API_KEY || "").trim(), sportsbook: book, league, live: "false" })}`);
    if (!r.ok) return res.status(200).json({ book, league, status: r.status, markets: {} });
    const d = await r.json();
    const markets = {};
    let sample = null, links = null;
    for (const e of d.events || []) for (const o of e.odds || []) {
      markets[o.market] = (markets[o.market] || 0) + 1;
      links ||= o.links || null;
      if (!sample && /fantasy/i.test(o.market || "")) sample = o;
    }
    res.setHeader("Cache-Control", "s-maxage=300");
    res.status(200).json({ book, league, status: 200, events: (d.events || []).length, link_sample: links, markets, fantasy_sample: sample });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
