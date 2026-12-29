// Smart money: exchange orders waiting to bet one side of a player prop at worse odds than a sportsbook pays right now.
// Someone resting a 17% bid on an Over (+489) would take +489 or better, so a book paying +550 beats what they're asking for.
import { kalshiPlayers, kalshiBooks, teamCode } from "./kalshi.js";
import { polymarketPlayers, polymarketBooks, polymarketGameUrl } from "./polymarket.js";
import { novigProps, toAm } from "./novig.js";
import { ALL_MARKETS, gameKey } from "./sgp.js";
import { BOOKS } from "./builder.js";
import { fanaticsLink } from "./outliers.js";
import { normName, implied } from "./model.js";
import { liveGames } from "./live.js";
import { players as espnPlayers } from "./espn.js";
import { logOdds } from "./oddslog.js";
import { remember } from "./remember.js";
import { curve, chances, bestMiddles } from "./middle.js";
import { gather, betLink, espnTeams, soFar } from "./arbs.js"; // arbs.js also imports from here, so use these only inside functions
export { remember };

const etDate = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const MIN_P = 0.03, MAX_P = 0.88; // outside this it's mostly lines that are already decided, or lottery tickets
const MAX_ROWS = 150;

/** One book's feed -> [{ gk, start, key, name, stat, n, side, odds, link }]. "Over 24.5" is n = 25. */
export function parseSides(d, book, live = false, now = Date.now()) {
  const out = [];
  for (const e of d.events || []) {
    if (!e.date || Boolean(e.live) !== live || (!live && Date.parse(e.date) <= now)) continue;
    const away = teamCode(e.teams?.away?.name), home = teamCode(e.teams?.home?.name);
    if (!away || !home) continue;
    const gk = gameKey(etDate(e.date), away, home);
    for (const o of e.odds || []) {
      const stat = ALL_MARKETS[o.market], sel = o.selection || {}, name = o.player?.name || sel.name, line = Number(sel.line), odds = Number(String(o.price ?? "").replace("+", ""));
      const side = { Over: "over", Under: "under" }[sel.side];
      if (!stat || !side || !name || sel.line == null || !(line % 1) || !(Math.abs(odds) >= 100)) continue;
      const link = book === "fanatics" ? fanaticsLink(o.links) : [o.links?.desktop, o.links?.mobile].find((l) => /^https:/.test(l || "")) || null;
      out.push({ gk, start: e.date, key: normName(name), name, stat, n: line + 0.5, side, odds, link, id: o.id || null });
    }
  }
  return out;
}

const good = (p) => p >= MIN_P && p <= MAX_P;
/** Highest bid for each side: { over, under } as chances. */
const topBids = (exs) => ({ over: Math.max(0, ...exs.map((x) => x.over || 0)), under: Math.max(0, ...exs.map((x) => x.under || 0)) });

/** Orders resting on one side, best first, as { ex, p, contracts } with each contract paying $1. */
export function sideLevels(books, side) {
  return Object.entries(books).flatMap(([ex, b]) => (b[side] || []).map(([p, contracts]) => ({ ex, p, contracts }))).filter((l) => l.p > 0 && l.p < 1 && l.contracts > 0).sort((a, b) => b.p - a.p);
}
/** Middle of the best bid and best offer across exchanges. An offer on one side is a bid on the other. */
export function fairChance(books, side) {
  const bid = sideLevels(books, side)[0]?.p, against = sideLevels(books, side === "over" ? "under" : "over")[0]?.p;
  return bid == null ? null : against == null ? bid : (bid + 1 - against) / 2;
}

/** Kalshi's own page for a prop, opened on that player's line. */
export const kalshiPropUrl = ({ id, event }) => `https://kalshi.com/markets/${event.split("-")[0].toLowerCase()}/event/${event.toLowerCase()}?marketTicker=${id}`;

/** Odds to bet a side at each exchange right now, before fees: taking the best bid on the other side. { kalshi: { over, under } } */
export function takeOdds(books) {
  const at = (b, against) => { const bid = sideLevels({ x: b }, against)[0]?.p; return bid == null ? null : toAm(1 - bid); };
  return Object.fromEntries(Object.entries(books).map(([ex, b]) => [ex, { over: at(b, "under"), under: at(b, "over") }]));
}

/** Every place's price both ways, for the odds table: [place, line, over, under, $ at the over price, $ within 5 cents of it, the same two for under].
 *  A place without this line shows its closest one. Exchange prices are before fees. */
export function oddsBoard(p, books, ladder) {
  const out = [], far = Math.max(2, p.n * 0.25), near = ladder.filter((x) => x !== p && Math.abs(x.n - p.n) <= far).sort((a, b) => Math.abs(a.n - p.n) - Math.abs(b.n - p.n));
  const buy = (book, against) => { // buying one side takes the bids on the other
    const ls = sideLevels({ x: book }, against); if (!ls.length) return [null, 0, 0];
    const cost = (xs) => Math.round(xs.reduce((n, l) => n + l.contracts * (1 - l.p), 0)), top = ls[0].p; return [toAm(1 - top), cost(ls.filter((l) => l.p === top)), cost(ls.filter((l) => l.p >= top - 0.05 - 1e-9))];
  };
  for (const ex of ["kalshi", "polymarket", "novig"]) {
    if (books[ex]) { const [o, oa, ot] = buy(books[ex], "under"), [u, ua, ut] = buy(books[ex], "over"); if (o != null || u != null) { out.push([ex, p.n - 0.5, o, u, oa, ot, ua, ut]); continue; } }
    if (ex === "polymarket") continue; // its listed prices can be old, so only ones just read are shown
    const x = near.find((q) => q.ex[ex]?.over > 0 || q.ex[ex]?.under > 0), at = (b) => (b > 0 && b < 1 ? toAm(1 - b) : null); if (x) out.push([ex, x.n - 0.5, at(x.ex[ex].under), at(x.ex[ex].over)]);
  }
  for (const b of BOOKS) { const has = (q) => q.odds.over[b] != null || q.odds.under[b] != null, both = (q) => q.odds.over[b] != null && q.odds.under[b] != null, x = has(p) ? p : near.find(both) || near.find(has); if (x) out.push([b, x.n - 0.5, x.odds.over[b] ?? null, x.odds.under[b] ?? null]); }
  return out;
}

async function pool(items, size, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (i < items.length) await fn(items[i++]); })); }

export async function findSmart({ live = false, fetchImpl = fetch, espn = espnPlayers, scores = liveGames, mem = {} } = {}) {
  const t0 = Date.now(), lag = {}, fast = live ? 4000 : 20_000, hold = live ? 30_000 : 180_000, src = (key, ttl, fn, none) => remember(mem, `${key}|${live}`, ttl, hold, fn).catch(() => none);
  const key = (process.env.ODDSBLAZE_API_KEY || "").trim();
  if (!key) throw new Error("ODDSBLAZE_API_KEY is not set in Vercel");
  const feed = async (book) => {
    const got = await src(book, fast, async () => {
      const r = await fetchImpl(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: book, league: "nba", market: Object.keys(ALL_MARKETS).join(","), live: String(live) })}`, { signal: AbortSignal.timeout(live ? 4000 : 25_000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const d = await r.json();
      return { at: Date.parse(d.updated) || null, list: parseSides(d, book, live) };
    }, { at: null, list: [] });
    if (got.at) lag[book] = Math.max(0, Math.round((Date.now() - got.at) / 1000));
    return got.list;
  };
  const getBox = () => (live ? Promise.resolve(scores({ fetchImpl })).catch(() => null) : null), none = { league: "nba", live, games: 0, rows: [], books: {}, exchanges: {}, lag };
  // With no game on, stop here: OddsBlaze allows 300 requests a minute and live NFL needs them. Once a game is on, scores load alongside the odds.
  if (live && !mem.nbaOn?.v) { const b = await getBox(); if (b && !Object.keys(b).length) return { ...none, took: Date.now() - t0, updated_at: new Date().toISOString() }; }
  const [feeds, kal, nov, faces, scored] = await Promise.all([Promise.all(BOOKS.map(feed)), src("kalshi", fast, () => kalshiPlayers({ fetchImpl, all: true }), []),
    src("novig", live ? 7000 : 20_000, () => novigProps({ fetchImpl, live }), []), espn([], "nba").catch(() => ({})), getBox()]), box = scored || {};
  if (live) mem.nbaOn = { t: Date.now(), v: Object.keys(box).length };

  const games = {}, props = {}, byDay = {}; // props: "game|player|stat|n"
  feeds.forEach((list, i) => list.forEach((o) => {
    games[o.gk] ||= { start: o.start };
    const p = (props[`${o.gk}|${o.key}|${o.stat}|${o.n}`] ||= { gk: o.gk, key: o.key, name: o.name, stat: o.stat, n: o.n, odds: { over: {}, under: {} }, links: { over: {}, under: {} }, ids: { over: {}, under: {} }, ex: {} });
    p.odds[o.side][BOOKS[i]] = o.odds;
    if (o.id) p.ids[o.side][BOOKS[i]] = o.id;
    if (o.link) p.links[o.side][BOOKS[i]] = o.link;
    byDay[`${o.gk.split("|")[0]}|${o.key}`] = o.gk;
  }));
  const list = Object.keys(games).map((gk) => { const [date, away, home] = gk.split("|"); return { date, away, home }; });
  const pol = await src("poly", live ? 15_000 : 60_000, () => polymarketPlayers(list, { fetchImpl }), []);
  for (const [ex, ps] of [["kalshi", kal], ["polymarket", pol]]) for (const pl of ps) for (const [stat, ls] of Object.entries(pl.lines)) for (const [n, l] of Object.entries(ls)) {
    const p = props[`${gameKey(pl.game.date, pl.game.away, pl.game.home)}|${pl.key}|${stat}|${n}`];
    if (p) p.ex[ex] = { id: l.ticker, event: l.event, url: ex === "polymarket" ? polymarketGameUrl(pl) : null, over: l.yb, under: l.nb };
  }
  for (const m of nov) {
    const p = props[`${byDay[`${etDate(m.start)}|${m.key}`]}|${m.key}|${m.stat}|${m.n}`];
    if (p) p.ex.novig = { over: m.leg.bids?.over?.[0], under: m.leg.bids?.under?.[0], book: { over: m.leg.bids?.over ? [m.leg.bids.over] : [], under: m.leg.bids?.under ? [m.leg.bids.under] : [] } };
  }

  const saving = logOdds(Object.values(props), live).catch(() => 0); // builds the history behind the odds graph
  const rows = await rank(props, { league: "nba", live, fetchImpl, mem, hold, faces, boxOf: (gk) => box[gk], startOf: (gk) => games[gk].start });
  await saving;
  return { league: "nba", live, games: live && scored ? Object.keys(box).length : null, rows, books: Object.fromEntries(BOOKS.map((b, i) => [b, feeds[i].length])), exchanges: { kalshi: kal.length, polymarket: pol.length, novig: nov.length }, lag, took: Date.now() - t0, updated_at: new Date().toISOString() };
}

/** Offers from arbs.js -> props as findSmart builds them. An exchange offer to sell one side at 0.79 is someone's 0.21 bid on the other. */
export function offerProps(offers) {
  const props = {}, OTHER = { over: "under", under: "over" };
  for (const o of offers) {
    if (!o.who || !(o.line % 1)) continue;
    const n = o.line + 0.5, side = o.side === "o" ? "over" : "under";
    const p = (props[`${o.g}|${o.who}|${o.stat}|${n}`] ||= { gk: o.g, key: o.who, name: o.name, stat: o.stat, n, odds: { over: {}, under: {} }, links: { over: {}, under: {} }, ids: { over: {}, under: {} }, ex: {} });
    if (o.raw == null) { const was = p.odds[side][o.v]; if (was == null || o.cost < implied(was)) { p.odds[side][o.v] = o.odds; p.links[side][o.v] = betLink(o); } continue; }
    const x = (p.ex[o.v] ||= {}), bid = +(1 - o.raw).toFixed(4), want = OTHER[side]; if (x[want] >= bid) continue;
    x[want] = bid;
    if (o.v === "kalshi") x.id = new URL(o.link).searchParams.get("marketTicker");
    else if (o.v === "polymarket") x.id = o.slug;
    else x.book = { over: [], under: [], ...x.book, [want]: [[bid, o.avail || 0]] };
    if (o.v === "kalshi") x.url = o.link;
  }
  return props;
}
/** The same for NFL, from the odds the Arbitrage page already reads (all eight books and all three exchanges). */
export async function findSmartNfl({ live = false, fetchImpl = fetch, espn = espnPlayers, scores = liveGames, mem = {} } = {}) {
  const { done, offers, starts, boxOf } = await gather("nfl", { live, fetchImpl, scores, mem });
  if (!offers) return done({});
  const faces = await espn(espnTeams("nfl", Object.keys(starts)), "nfl").catch(() => ({}));
  return done({ rows: await rank(offerProps(offers), { league: "nfl", live, fetchImpl, mem, hold: live ? 12_000 : 180_000, faces, boxOf, startOf: (g) => new Date(starts[g]).toISOString() }) });
}

/** Props with every place's prices -> plays, most sharp money first. */
async function rank(props, { league, live, fetchImpl, mem, hold, faces, boxOf, startOf }) {
  // Only read full order books where a sportsbook already beats the highest bid.
  const near = [];
  for (const p of Object.values(props)) {
    const top = topBids(Object.values(p.ex));
    for (const side of ["over", "under"]) {
      const best = Math.min(1, ...Object.values(p.odds[side]).map(implied));
      if (good(top[side]) && best < top[side]) near.push({ p, side, gap: top[side] / best });
    }
  }
  near.sort((a, b) => b.gap - a.gap);
  const picked = near.slice(0, 200), want = [...new Set(picked.map((x) => x.p))];
  const kb = await kalshiBooks(want.map((p) => p.ex.kalshi?.id).filter(Boolean), { fetchImpl }).catch(() => ({}));
  const pm = want.filter((p) => p.ex.polymarket).slice(0, 200), pb = pm.length ? await polymarketBooks([...new Set(pm.map((p) => p.ex.polymarket.id))], { fetchImpl, mem, keep: hold, ttl: live ? 1800 : 30_000, wait: live ? 2500 : 7000 }).catch(() => ({})) : {};
  for (const p of pm) p.ex.polymarket.book = pb[p.ex.polymarket.id] || null;

  const ladder = {}; // every line posted for a player and stat, to find middles
  for (const p of Object.values(props)) (ladder[`${p.gk}|${p.key}|${p.stat}`] ||= []).push(p);
  const rows = [];
  for (const { p, side } of picked) {
    const books = {};
    if (kb[p.ex.kalshi?.id]) books.kalshi = kb[p.ex.kalshi.id];
    for (const ex of ["polymarket", "novig"]) if (p.ex[ex]?.book) books[ex] = p.ex[ex].book;
    const levels = sideLevels(books, side), fair = fairChance(books, side), odds = p.odds[side], best = Math.min(1, ...Object.values(odds).map(implied));
    if (!levels.length || !good(levels[0].p) || best >= levels[0].p) continue;
    const face = faces[p.key], { players, ...score } = boxOf(p.gk) || {}, [, away, home] = p.gk.split("|");
    const st = players?.[p.key], now = soFar(p.stat, st), has = now ?? 0, other = side === "over" ? "under" : "over";
    const middles = bestMiddles(p.stat, side, p.n - 0.5, best, ladder[`${p.gk}|${p.key}|${p.stat}`].flatMap((x) => Object.entries(x.odds[other]).map(([b, o]) => ({ b, l: x.n - 0.5, o, c: implied(o), k: x.links[other][b] }))), chances([{ line: p.n - 0.5, p: side === "over" ? fair : 1 - fair }, ...ladder[`${p.gk}|${p.key}|${p.stat}`].filter((x) => x.n !== p.n).flatMap((x) => Object.keys(x.odds.over).filter((b) => x.odds.under[b] != null).map((b) => ({ line: x.n - 0.5, p: implied(x.odds.over[b]) / (implied(x.odds.over[b]) + implied(x.odds.under[b])) })))], (q, l) => curve(p.stat, q, l, has)), 3);
    rows.push({ ...(middles.length ? { middles } : {}), id: `${p.gk}|${p.key}|${p.stat}|${p.n}|${side}`, league, has: now, player: face?.name || p.name, team: face?.team || null, photo: face?.photo || null, stats: st || null,
      game: { key: p.gk, away, home, start: startOf(p.gk), live, ...score }, stat: p.stat, line: p.n - 0.5, side, fair: +fair.toFixed(4),
      // win: what these orders pay out in profit, which is also how much can be bet against them. risk: what they put up.
      levels: levels.filter((l) => l.p > best * 0.8).slice(0, 14).map((l) => ({ ex: l.ex, p: l.p, odds: toAm(l.p), win: Math.round(l.contracts * (1 - l.p)), risk: Math.round(l.contracts * l.p) })),
      books: odds, against: p.odds[side === "over" ? "under" : "over"], links: p.links[side], take: takeOdds(books), board: oddsBoard(p, books, ladder[`${p.gk}|${p.key}|${p.stat}`]), ids: p.ids[side], ticker: p.ex.kalshi?.id || null, kalshi: p.ex.kalshi?.url || (p.ex.kalshi?.event ? kalshiPropUrl(p.ex.kalshi) : null),
      total: levels.filter((l) => l.p > best).reduce((s, l) => s + l.contracts * (1 - l.p), 0) });
  }
  return rows.sort((a, b) => b.total - a.total).slice(0, MAX_ROWS).map(({ total, ...r }) => r);
}

const cache = {}, mem = {};
/** Shared by visitors for just under 2 seconds in live games and 12 seconds before them. Exchange orders are read again each time; sportsbooks every 4 seconds live, to stay inside the plan. */
export function smart(live, { league = "nba", ...opts } = {}) {
  const id = `${league}|${live}`, hit = cache[id];
  if (hit && Date.now() - hit.t < (live ? 1800 : 12_000)) return hit.v;
  for (const k of Object.keys(mem)) if (Date.now() - mem[k].t > 600_000) delete mem[k];
  const v = (league === "nfl" ? findSmartNfl : findSmart)({ live, mem, ...opts }), mine = (cache[id] = { t: Date.now(), v });
  v.catch(() => { if (cache[id] === mine) delete cache[id]; });
  return v;
}
