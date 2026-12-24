// SGP builder: pick any player legs, then price the same parlay at Kalshi, Polymarket US, Novig and every OddsBlaze book.
import { kalshiPlayers, kalshiConfigured, comboQuote, kalshiComboUrl, kalshiMarketAsk } from "./kalshi.js";
import { polymarketPlayers, polymarketConfigured, polymarketQuote, polymarketComboUrl } from "./polymarket.js";
import { novigProps, novigParlay, novigParlayUrl, toAm } from "./novig.js";
import { bookLegs, sgpPrice, ALL_MARKETS } from "./sgp.js";
import { fanaticsParlayLink } from "./outliers.js";
import { players as espnPlayers } from "./espn.js";
import { liveGames } from "./live.js";

export const BOOKS = ["fanatics", "betmgm", "betrivers", "caesars", "draftkings", "fanduel", "thescore", "hard-rock"];
export const EXCHANGES = ["kalshi", "polymarket", "novig"];
export const PARTS = { pts: ["pts"], reb: ["reb"], ast: ["ast"], ra: ["reb", "ast"], pr: ["pts", "reb"], pa: ["pts", "ast"], pra: ["pts", "reb", "ast"], threes: ["threes"], stl: ["stl"], blk: ["blk"] };
const LABEL = { pts: "points", reb: "rebounds", ast: "assists", ra: "reb+ast", pr: "pts+reb", pa: "pts+ast", pra: "pts+reb+ast", threes: "threes", stl: "steals", blk: "blocks" };
const FRESH_MS = 180_000, LIVE_MS = 10_000;
const dec = (a) => (a > 0 ? 1 + a / 100 : 1 + 100 / -a);
const etDate = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const who = (l) => `${l.game}|${l.key}`;

/** The total of `parts` that this player's other legs already guarantee. */
function guaranteed(parts, legs) {
  let best = 0;
  legs.forEach((l, i) => {
    const mine = PARTS[l.stat];
    if (mine.every((x) => parts.includes(x))) best = Math.max(best, l.n + guaranteed(parts.filter((x) => !mine.includes(x)), legs.slice(i + 1)));
  });
  return best;
}
/** Splits legs into the ones that carry risk and the "free" ones that can't lose if those win (10+ reb and 10+ ast means 20+ R+A). */
export function splitLegs(legs) {
  const free = legs.filter((l) => guaranteed(PARTS[l.stat], legs.filter((o) => o !== l && who(o) === who(l) && PARTS[o.stat].length < PARTS[l.stat].length)) >= l.n);
  return { core: legs.filter((l) => !free.includes(l)), free };
}

/** True once the box score already covers this leg. */
export const isHit = (l, stats) => Boolean(stats) && PARTS[l.stat].reduce((n, x) => n + (stats[x] || 0), 0) >= l.n;

let kalshi = null; // which markets exist barely changes, so both boards share one list for a minute
function kalshiList(fetchImpl) {
  if (!kalshiConfigured()) return [];
  if (!kalshi || Date.now() - kalshi.t > 60_000) kalshi = { t: Date.now(), v: kalshiPlayers({ fetchImpl, all: true }).catch(() => { kalshi = null; return []; }) };
  return kalshi.v;
}
let boards = {};
/** Every NBA player with the lines each place lists: upcoming games (shared for 3 minutes) or games in progress (10 seconds). */
export async function loadBoard({ fetchImpl = fetch, espn = espnPlayers, live = false, scores = liveGames } = {}) {
  const id = live ? "live" : "pre", board = boards[id];
  if (board && Date.now() - board.t < (live ? LIVE_MS : FRESH_MS)) return board.v;
  const v = (async () => {
    const [books, kal, nov, faces, box] = await Promise.all([
      bookLegs({ fetchImpl, books: BOOKS, markets: ALL_MARKETS, live }),
      kalshiList(fetchImpl),
      novigProps({ fetchImpl, live }).catch((e) => { console.error("novig", e.message); return []; }),
      espn([], "nba").catch(() => ({})),
      live ? Promise.resolve(scores({ fetchImpl })).catch(() => ({})) : {}]);
    const games = {}, players = {}, byDay = {};
    const add = (gk, key, name) => (players[`${gk}|${key}`] ||= { game: gk, key, name, src: {} });
    for (const b of BOOKS) for (const [gk, g] of Object.entries(books[b]?.games || {})) {
      if (gk.includes("null") || (!live && Date.parse(g.start) <= Date.now())) continue;
      const [date, away, home] = gk.split("|");
      if (!games[gk]) { const { players: _, ...score } = box[gk] || {}; games[gk] = { date, away, home, start: g.start, ...(live ? { live: true, ...score } : {}) }; }
      for (const [key, p] of Object.entries(g.players)) {
        const { name, ...lines } = p;
        add(gk, key, name).src[b] = Object.fromEntries(Object.entries(lines).map(([s, ls]) => [s, Object.fromEntries(Object.entries(ls).filter(([x]) => Number(x) % 1).map(([x, l]) => [Number(x) + 0.5, l]))]));
      }
    }
    if (!Object.keys(games).length) { if (live) return { games, players, updated_at: new Date().toISOString() }; throw new Error("No NBA lines came back from OddsBlaze. Try again in a minute."); }
    const pol = polymarketConfigured() ? await polymarketPlayers(Object.values(games), { fetchImpl }).catch(() => []) : [];
    for (const [ex, ps] of [["kalshi", kal], ["polymarket", pol]]) for (const p of ps) {
      const gk = `${p.game.date}|${p.game.away}|${p.game.home}`;
      if (games[gk]) add(gk, p.key, p.name).src[ex] = p.lines;
    }
    for (const p of Object.values(players)) byDay[`${p.game.split("|")[0]}|${p.key}`] = p;
    for (const m of nov) { // Novig markets carry the player and start time, and nobody plays twice in a day
      const p = byDay[`${etDate(m.start)}|${m.key}`];
      if (p) (((p.src.novig ||= {})[m.stat] ||= {})[m.n] = m.leg);
    }
    for (const p of Object.values(players)) Object.assign(p, { name: faces[p.key]?.name || p.name, team: faces[p.key]?.team || null, photo: faces[p.key]?.photo || null, ...(live ? { stats: box[p.game]?.players[p.key] || null } : {}) });
    return { games, players, updated_at: new Date().toISOString() };
  })();
  const mine = (boards[id] = { t: Date.now(), v });
  v.catch(() => { if (boards[id] === mine) delete boards[id]; });
  return v;
}

/** What the page needs: lines[stat][n] = [Fanatics odds (or another book's), how many places list it]. */
export function publicBoard({ games, players, updated_at }) {
  const list = Object.values(players).map((p) => {
    const lines = {};
    for (const src of [...BOOKS, ...EXCHANGES]) for (const stat of Object.keys(PARTS)) for (const [n, l] of Object.entries(p.src[src]?.[stat] || {})) {
      const c = ((lines[stat] ||= {})[n] ||= [0, 0]);
      c[1]++;
      if (!c[0] && l.p > 0 && l.p < 1) c[0] = toAm(l.p);
    }
    return { game: p.game, key: p.key, name: p.name, team: p.team, photo: p.photo, stats: p.stats, lines };
  }).filter((p) => Object.keys(p.lines).length);
  // How many players each place has up for each game, so an empty book can be told apart from a missing line.
  const coverage = {};
  for (const p of Object.values(players)) for (const src of Object.keys(p.src)) { const c = (coverage[p.game] ||= {}); c[src] = (c[src] || 0) + 1; }
  return { games: Object.fromEntries(Object.entries(games).map(([k, g]) => [k, { ...g, posted: coverage[k] || {} }])), players: list, updated_at };
}

/** "2026-12-23|DEN|LAL|luka doncic|reb|10;..." -> legs */
export function parseSlip(s) {
  const legs = String(s || "").split(";").filter(Boolean).map((x) => { const [d, a, h, key, stat, n] = x.split("|"); return { game: `${d}|${a}|${h}`, key, stat, n: Number(n) }; });
  if (legs.length < 2 || legs.length > 12 || !legs.every((l) => l.key && Object.hasOwn(PARTS, l.stat) && Number.isInteger(l.n) && l.n > 0)) throw new Error("Pick 2 to 12 legs.");
  if (new Set(legs.map((l) => `${who(l)}|${l.stat}`)).size < legs.length) throw new Error("Pick one line per stat for each player.");
  return legs;
}

/** Streams { type: "rows" }, then one "price" per place, then "done". */
export async function priceSlip(emit, legs, { fetchImpl = fetch, espn = espnPlayers, quoteOpts = {}, limitMs = 75_000, live = false, scores = liveGames } = {}) {
  const now = live ? await loadBoard({ fetchImpl, espn, live, scores }) : { games: {}, players: {} };
  const later = legs.every((l) => now.players[who(l)]) ? { games: {}, players: {} } : await loadBoard({ fetchImpl, espn });
  const players = { ...later.players, ...now.players }, games = { ...later.games, ...now.games }, deadline = Date.now() + limitMs;
  const P = (l) => players[who(l)];
  if (!legs.every(P)) throw new Error(live ? "Nobody has live lines up for one of these players right now. It could be a timeout or a break, so try again in a moment." : "One of these games has started or its lines were taken down. Remove that leg and try again.");
  const split = splitLegs(legs), free = split.free, hits = split.core.filter((l) => isHit(l, P(l).stats)), core = split.core.filter((l) => !hits.includes(l));
  if (!core.length) throw new Error("Every leg has already hit, so there's nothing left to bet.");
  const at = (src, l) => P(l).src[src]?.[l.stat]?.[l.n];
  const text = (l) => `${l.n}+ ${LABEL[l.stat]}`, many = new Set(legs.map(who)).size > 1;
  const lacks = (src, ls) => ls.filter((l) => !at(src, l)).map((l) => (many ? `${P(l).name} ` : "") + text(l));

  // Books don't post near-certain lines (10+ points for Luka starts at 21+), so a leg that any book makes 90%+ likely can be left out.
  const nearLock = (l) => BOOKS.some((b) => Object.entries(P(l).src[b]?.[l.stat] || {}).some(([n, x]) => Number(n) >= l.n && x.p >= 0.9));
  const usable = (src, ls) => {
    const gone = ls.filter((l) => !at(src, l)), kept = ls.filter((l) => at(src, l));
    return gone.length && gone.every(nearLock) && splitLegs(kept).core.length > 1 ? { ls: kept, skips: lacks(src, gone) } : { ls };
  };

  // Fanatics usually pays more with a free R+A leg, so it's also priced with one even when it wasn't picked.
  let extra = free;
  if (!free.length) extra = [...new Set(core.map(who))].flatMap((w) => {
    const [r, a] = ["reb", "ast"].map((s) => core.find((l) => who(l) === w && l.stat === s));
    if (!r || !a || core.some((l) => who(l) === w && l.stat === "ra")) return [];
    const sum = r.n + a.n, n = Object.keys(P(r).src.fanatics?.ra || {}).map(Number).filter((x) => x <= sum && x > sum * 0.75).sort((x, y) => y - x)[0];
    return n ? [{ ...r, stat: "ra", n }] : [];
  });
  const whole = split.core; // legs that already hit still count toward a triple-double market
  const one = whole.length === 3 && new Set(whole.map(who)).size === 1 && ["pts", "reb", "ast"].every((s) => whole.some((l) => l.stat === s && l.n === 10)) ? P(whole[0]).src : {};
  const rows = [...(extra.length ? [{ id: "fanatics_free", book: "fanatics", with: extra.map((l) => (many ? `${P(l).name} ` : "") + text(l)) }] : []), ...[...BOOKS, ...EXCHANGES].map((b) => ({ id: b, book: b })),
    ...["kalshi", "novig"].filter((b) => one[b]?.td?.[1]).map((b) => ({ id: b + "_td", book: b, single: true }))];
  emit({ type: "rows", rows, free: free.map(text), hits: hits.map((l) => (many ? `${P(l).name} ` : "") + text(l)), games: new Set(core.map((l) => l.game)).size });

  // Games where this place has nothing up for anyone.
  const empty = (b) => [...new Set(core.map((l) => l.game))].some((g) => !Object.values(players).some((p) => p.game === g && p.src[b])) || undefined;
  const book = async (b, all) => {
    const { ls, skips } = usable(b, all), missing = lacks(b, ls);
    if (missing.length) return { missing, empty: empty(b) };
    const byGame = [...new Set(ls.map((l) => l.game))].map((gk) => ls.filter((l) => l.game === gk));
    let d = 1, link = null;
    for (const g of byGame) {
      const f = g.map((l) => at(b, l));
      const v = f.length === 1 ? { odds: toAm(f[0].p) } : await sgpPrice(b, f.map((x) => x.sgp), { fetchImpl, deadline, ...(live ? { fresh: 8000 } : {}) });
      if (v.odds == null) return { why: v.late ? "Ran out of time. Try again." : /not found/i.test(v.why || "") ? "No parlay price from this book" : v.why || v.error };
      d *= dec(v.odds); link = v.link || (f.length === 1 && [f[0].links?.desktop, f[0].links?.mobile].find((x) => /^https:/.test(x || ""))) || null;
    }
    if (b === "fanatics") link = fanaticsParlayLink(ls.map((l) => at(b, l).links)) || link; else if (byGame.length > 1) link = null;
    return { odds: toAm(1 / d), link, skips, est: byGame.length > 1 };
  };
  const exchange = async (b) => {
    const { ls: use, skips } = usable(b, core), missing = lacks(b, use);
    if (missing.length) return { missing, empty: empty(b) };
    const ls = use.map((l) => at(b, l));
    if (use.length < 2) { // one leg left: that's an ordinary single bet
      if (b === "polymarket") return { why: "Only one leg left, and a combo needs two" };
      const p = b === "kalshi" ? await kalshiMarketAsk(ls[0].ticker, { fetchImpl }) : ls[0].ask;
      return p > 0 && p < 1 ? { p, skips, link: b === "kalshi" ? `https://kalshi.com/markets/${ls[0].event.split("-")[0].toLowerCase()}/x/${ls[0].event.toLowerCase()}` : novigParlayUrl([ls[0].outcomeId]) } : { why: "Nobody is selling right now" };
    }
    const g = games[core[0].game];
    if (b === "novig") { const p = await novigParlay(ls.map((l) => l.outcomeId), { fetchImpl }); return p.price ? { p: p.price, skips, link: novigParlayUrl(ls.map((l) => l.outcomeId)) } : p; }
    const q = await (b === "kalshi" ? comboQuote : polymarketQuote)(ls, { fetchImpl, ...quoteOpts });
    const link = b === "kalshi" ? kalshiComboUrl(q.ticker, g) : polymarketComboUrl(q.ticker);
    return q.price ? { p: q.price, skips, link } : { why: "No market maker quoted this", link };
  };
  const single = async (b) => {
    const m = one[b].td[1], p = b === "kalshi" ? await kalshiMarketAsk(m.ticker, { fetchImpl }) : m.ask;
    return p > 0 && p < 1 ? { p, link: b === "kalshi" ? `https://kalshi.com/markets/kxnba3d/x/${m.event.toLowerCase()}` : novigParlayUrl([m.outcomeId]) } : { why: "Nobody is selling right now" };
  };
  // Kalshi's fee is 7% x p x (1-p) and Polymarket US's is 11% of the same; the odds shown already include it.
  const FEE = { kalshi: 0.07, polymarket: 0.11 };
  await Promise.all(rows.map(async (r) => {
    let v;
    try { v = r.single ? await single(r.book) : EXCHANGES.includes(r.book) ? await exchange(r.book) : await book(r.book, r.with ? [...core, ...extra] : core); }
    catch (e) { v = { why: e.message }; }
    if (v.p) { const cost = Math.min(v.p + (FEE[r.book] || 0) * v.p * (1 - v.p), 0.999); v = { odds: toAm(cost), raw: toAm(v.p), link: v.link, skips: v.skips }; }
    emit({ type: "price", id: r.id, ...v });
  }));
  emit({ type: "done", updated_at: new Date().toISOString() });
}
export const resetBoard = () => { boards = {}; kalshi = null; };
