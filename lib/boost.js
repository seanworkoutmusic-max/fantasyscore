// Fanatics SGPs with a "free" leg: 10+ rebounds and 10+ assists already guarantees 20+ rebounds + assists, but Fanatics
// raises the payout for adding it. This prices that version against the same bet, without the extra leg, everywhere else.
import { kalshiPlayers, kalshiConfigured, comboQuote, kalshiComboUrl } from "./kalshi.js";
import { polymarketPlayers, polymarketConfigured, polymarketQuote, polymarketComboUrl } from "./polymarket.js";
import { bookLegs, sgpPrice } from "./sgp.js";
import { fanaticsParlayLink } from "./outliers.js";
import { players as espnPlayers } from "./espn.js";

export const BOOST_BOOKS = ["betmgm", "betrivers", "draftkings", "fanduel"];
// Legs that carry the risk. The rebounds + assists line added on top is never higher than their sum, so it always wins with them.
export const BOOSTS = { ra10: { reb: 10, ast: 10 }, td: { pts: 10, reb: 10, ast: 10 }, ra6: { reb: 6, ast: 6 }, ra4: { reb: 4, ast: 4 } };
const MAX_ROWS = 25, LIMIT_MS = 240_000;

export function buildBoostRows(books, exchanges, combo, now = Date.now()) {
  const legs = Object.entries(BOOSTS[combo]).map(([stat, threshold]) => ({ stat, threshold })), sum = BOOSTS[combo].reb + BOOSTS[combo].ast;
  const byKey = Object.fromEntries(Object.entries(exchanges).map(([ex, ps]) => [ex, new Map(ps.map((p) => [`${p.game.date}|${p.game.away}|${p.game.home}|${p.key}`, p]))]));
  const rows = [];
  for (const [gk, g] of Object.entries(books.fanatics?.games || {})) {
    if (Date.parse(g.start) <= now) continue;
    const [date, away, home] = gk.split("|");
    for (const [key, p] of Object.entries(g.players)) {
      const base = legs.map((l) => p[l.stat]?.[l.threshold - 0.5]);
      // Highest R+A line that the other legs already guarantee (20+, or 19+/18+ when that's what is posted), but not a trivial one.
      const line = Object.keys(p.ra || {}).map(Number).filter((x) => x + 0.5 <= sum && x + 0.5 > sum * 0.75).sort((a, b) => b - a)[0];
      if (!base.every(Boolean) || line == null) continue;
      const sgps = {}, ex = {};
      for (const b of BOOST_BOOKS) {
        const f = legs.map((l) => books[b]?.games?.[gk]?.players[key]?.[l.stat]?.[l.threshold - 0.5]);
        if (f.every(Boolean)) sgps[b] = f.map((x) => x.sgp);
      }
      for (const [name, m] of Object.entries(byKey)) {
        const f = legs.map((l) => m.get(`${gk}|${key}`)?.lines[l.stat]?.[l.threshold]);
        if (f.every(Boolean)) ex[name] = f;
      }
      if (!Object.keys(sgps).length && !Object.keys(ex).length) continue;
      const chance = base.reduce((x, l) => x * (l.p || 0), 1);
      if (combo.startsWith("ra") && combo !== "ra10" && (chance < 0.04 || chance > 0.65)) continue;
      const plain = base.map((x) => x.sgp);
      rows.push({ id: `${gk}|${key}`, key, player: p.name, game: { date, away, home, code: gk, start: g.start }, legs, extra: line + 0.5, boosted: [...plain, p.ra[line].sgp], plain, sgps, ex, chance,
        links: { fanatics: fanaticsParlayLink([...base, p.ra[line]].map((x) => x.links)), plain: fanaticsParlayLink(base.map((x) => x.links)) } });
    }
  }
  return rows.sort((a, b) => b.chance - a.chance);
}

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

export async function runBoost(emit, { combo = "ra10", fetchImpl = fetch, espn = espnPlayers, quoteOpts = {}, limitMs = LIMIT_MS } = {}) {
  const deadline = Date.now() + limitMs;
  const books = await bookLegs({ fetchImpl, books: ["fanatics", ...BOOST_BOOKS] });
  if (books.fanatics.error) throw new Error(`Fanatics odds didn't load from OddsBlaze (${books.fanatics.error})`);
  const games = Object.entries(books.fanatics.games).filter(([, g]) => Date.parse(g.start) > Date.now()).map(([k]) => { const [date, away, home] = k.split("|"); return { date, away, home }; });
  const live = { kalshi: kalshiConfigured(), polymarket: polymarketConfigured() };
  const [kal, pol, faces] = await Promise.all([
    live.kalshi ? kalshiPlayers({ fetchImpl }).catch(() => []) : [], live.polymarket ? polymarketPlayers(games, { fetchImpl }).catch(() => []) : [], espn([], "nba").catch(() => ({}))]);
  const all = buildBoostRows(books, { kalshi: kal, polymarket: pol }, combo), rows = all.slice(0, MAX_ROWS);
  emit({ type: "rows", venue: "fanatics", combo, left_out: all.length - rows.length, updated_at: new Date().toISOString(),
    rows: rows.map((r) => ({ id: r.id, player: faces[r.key]?.name || r.player, team: faces[r.key]?.team || null, photo: faces[r.key]?.photo || null, game: r.game, legs: r.legs, extra: r.extra, books: ["fanatics", "plain", ...Object.keys(r.ex), ...Object.keys(r.sgps)] })) });

  const quote = (ex, fn, url, size) => pool(rows.filter((r) => r.ex[ex]), size, async (r) => {
    try {
      const q = Date.now() > deadline ? { price: null } : await fn(r.ex[ex], { fetchImpl, ...quoteOpts });
      emit({ type: "price", id: r.id, book: ex, odds: q.price ? toAm(q.price) : null, link: url(q.ticker, r.game), why: q.price ? undefined : "No market maker quoted this combo" });
    } catch (e) { emit({ type: "price", id: r.id, book: ex, odds: null, why: e.message }); }
  });
  // Fanatics with the free leg first, then books that answer, then Fanatics without it.
  const jobs = [];
  for (const b of ["fanatics", "betmgm", "betrivers", "plain", "draftkings", "fanduel"]) for (const r of rows) {
    const s = b === "fanatics" ? r.boosted : b === "plain" ? r.plain : r.sgps[b];
    if (s) jobs.push([r, b, s]);
  }
  const tally = {};
  const sgps = pool(jobs, 8, async ([r, book, s]) => {
    const t = (tally[book] ||= { ok: 0, miss: 0 }), skip = ["draftkings", "fanduel"].includes(book) && !t.ok && t.miss >= 3;
    const v = skip ? { none: true, why: "skipped: no parlay prices from this book right now" } : await sgpPrice(book === "plain" ? "fanatics" : book, s, { fetchImpl, deadline });
    if (v.odds != null) t.ok++; else t.miss++;
    emit({ type: "price", id: r.id, book, odds: v.odds ?? null, link: v.odds != null ? r.links[book] || v.link : undefined, why: v.late ? "Ran out of time. Press Refresh." : v.why || v.error });
  });
  await Promise.all([sgps, quote("kalshi", comboQuote, kalshiComboUrl, 5), quote("polymarket", polymarketQuote, polymarketComboUrl, 4)]);
  emit({ type: "done", updated_at: new Date().toISOString() });
}
const toAm = (p) => (p >= 0.5 ? Math.round((-100 * p) / (1 - p)) : Math.round((100 * (1 - p)) / p));
