// SGP scanner: finds every triple-double combo an exchange (Kalshi or Polymarket US) offers, gets a live quote and each book's
// SGP price for the same legs, and streams them out as they arrive. The page does the EV math.
import { kalshiPlayers, kalshiConfigured, COMBOS, comboQuote, kalshiGameUrl, kalshiComboUrl } from "./kalshi.js";
import { polymarketPlayers, polymarketConfigured, polymarketQuote, polymarketGameUrl, polymarketComboUrl } from "./polymarket.js";
import { runBoost, BOOSTS } from "./boost.js";
import { runMgm, MGM_COMBOS } from "./mgm.js";
import { SGP_BOOKS, bookLegs, gameKey, sgpPrice } from "./sgp.js";
import { players as espnPlayers } from "./espn.js";

// fee: taker fee per contract is fee x price x (1 - price)
export const VENUES = {
  kalshi: { configured: kalshiConfigured, players: (_games, o) => kalshiPlayers(o), quote: comboQuote, gameUrl: (p) => kalshiGameUrl(p.game), comboUrl: kalshiComboUrl, fee: 0.07 },
  polymarket: { configured: polymarketConfigured, players: polymarketPlayers, quote: polymarketQuote, gameUrl: polymarketGameUrl, comboUrl: polymarketComboUrl, fee: 0.11 },
};

// Two-leg combos fit far more players than one scan can price, so those skip near-locks and longshots and keep the likeliest.
// Double-doubles go higher, because the best bigs are favorites to get one, and stop around +900: past that books take far more vig than the page assumes, so EVs look huge but are not real.
const MAX_ROWS = 45, CHANCE = { ra6: [0.04, 0.65], ra4: [0.04, 0.65], pr10: [0.1, 0.92] };
const LIMIT_MS = 240_000; // Vercel stops the function at 300s
const FRESH_MS = 60_000; // visitors within a minute share one scan

/** Combos that at least one book can price, most likely first. */
export function buildRows(players, books, now = Date.now(), gameUrl = VENUES.kalshi.gameUrl, combo = "td") {
  const rows = [];
  for (const p of players) {
    const at = gameKey(p.game.date, p.game.away, p.game.home);
    // 10+ points when most books list it; otherwise the next points line that they do (big scorers often start at 15+ or 20+).
    let pick = null;
    for (const legs of COMBOS[combo](p)) {
      const found = {};
      for (const b of SGP_BOOKS) {
        const f = legs.map((l) => books[b]?.games?.[at]?.players[p.key]?.[l.stat]?.[l.threshold - 0.5]);
        if (f.every(Boolean)) found[b] = f;
      }
      const n = Object.keys(found).length;
      if (n && (!pick || n > pick.n)) pick = { legs, found, n };
      if (n >= 3) break;
    }
    if (!pick) continue;
    const { legs, found } = pick;
    const start = SGP_BOOKS.map((b) => books[b]?.games?.[at]?.start).find(Boolean);
    const sgps = Object.fromEntries(Object.entries(found).map(([b, f]) => [b, f.map((x) => x.sgp)]));
    const chance = Math.max(...Object.values(found).map((f) => f.reduce((x, l) => x * (l.p || 0), 1)));
    if (Date.parse(start) <= now) continue;
    rows.push({ id: `${p.code}|${p.key}`, key: p.key, player: p.name, team: p.team, game: { ...p.game, code: p.code, start }, legs, sgps, chance, link: gameUrl(p) });
  }
  return rows.sort((a, b) => b.chance - a.chance);
}

const silent = new Set(["draftkings", "fanduel"]); // OddsBlaze returned no NBA parlay prices for these when this was built

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

/** Games any book has pregame player props for. */
export function pregameGames(books, now = Date.now()) {
  const games = new Map();
  for (const b of Object.values(books)) for (const [k, g] of Object.entries(b.games || {})) {
    const [date, away, home] = k.split("|");
    if (Date.parse(g.start) > now && away !== "null" && home !== "null") games.set(k, { date, away, home });
  }
  return [...games.values()];
}

export async function runScan(emit, { venue = "kalshi", combo = "td", fetchImpl = fetch, espn = espnPlayers, quoteOpts = {}, limitMs = LIMIT_MS } = {}) {
  const deadline = Date.now() + limitMs;
  const v = VENUES[venue];
  const feed = bookLegs({ fetchImpl });
  const [players, books, faces] = await Promise.all([feed.then((b) => v.players(pregameGames(b), { fetchImpl })), feed, espn([], "nba").catch(() => ({}))]);
  const all = buildRows(players, books, Date.now(), v.gameUrl, combo).filter((r) => !CHANCE[combo] || (r.chance >= CHANCE[combo][0] && r.chance <= CHANCE[combo][1]));
  const rows = all.slice(0, MAX_ROWS);
  const keyed = v.configured();
  emit({
    type: "rows", venue, combo, left_out: all.length - rows.length, keyed, fee: v.fee, updated_at: new Date().toISOString(),
    books: Object.fromEntries(SGP_BOOKS.map((b) => [b, books[b].error || "ok"])),
    rows: rows.map((r) => ({ id: r.id, player: r.player, team: r.team || faces[r.key]?.team || null, photo: faces[r.key]?.photo || null, game: r.game, link: r.link,
      legs: r.legs.map(({ stat, threshold }) => ({ stat, threshold })), books: Object.keys(r.sgps) })),
  });

  let keyBad = false;
  const quotes = !keyed ? null : pool(rows, 5, async (r) => {
    if (keyBad || Date.now() > deadline) return emit({ type: "quote", id: r.id, price: null });
    try {
      const q = await v.quote(r.legs, { fetchImpl, ...quoteOpts });
      emit({ type: "quote", id: r.id, ...q, link: v.comboUrl(q.ticker, r.game) });
    }
    catch (e) {
      const auth = e.auth || /KALSHI_PRIVATE_KEY/.test(e.message);
      if (auth && !keyBad) { keyBad = true; emit({ type: "notice", text: e.message }); }
      emit({ type: "quote", id: r.id, price: null, error: e.message });
    }
  });

  // One price per player first, then second and third opinions, so every row gets an EV early. Books that priced
  // nothing last time go last, and a book is dropped after 3 straight misses so it can't use up the request limit.
  const order = [...SGP_BOOKS].sort((a, b) => (silent.has(a) ? 1 : 0) - (silent.has(b) ? 1 : 0));
  const jobs = [];
  for (let n = 0; n < order.length; n++) for (const r of rows) { const b = order.filter((x) => r.sgps[x])[n]; if (b) jobs.push([r, b]); }
  const failed = {}, tally = {};
  const sgps = pool(jobs, 8, async ([r, book]) => {
    const t = (tally[book] ||= { ok: 0, miss: 0 });
    const s = failed[book] ? { error: failed[book] } : !t.ok && t.miss >= 3 ? { none: true, why: "skipped: no prices from this book right now" }
      : await sgpPrice(book, r.sgps[book], { fetchImpl, deadline });
    if (s.odds != null) { t.ok++; silent.delete(book); } else if (s.none && ++t.miss >= 3 && !t.ok) silent.add(book);
    if (/plan/.test(s.error || "") && !failed[book]) { failed[book] = s.error; emit({ type: "book", book, error: s.error }); }
    emit({ type: "sgp", id: r.id, book, ...s });
  });
  await Promise.all([quotes, sgps]);
  emit({ type: "done", updated_at: new Date().toISOString() });
}

const EXTRA = { fanatics: { run: runBoost, combos: BOOSTS, first: "ra10" }, betmgm: { run: runMgm, combos: MGM_COMBOS, first: "td" } };
const scans = {}; // latest scan per exchange and combo
/** Streams a scan to `send`, joining one already running (or finished in the last minute) instead of starting another. */
export async function streamScan(send, opts = {}) {
  const extra = Object.hasOwn(EXTRA, opts.venue || "") ? EXTRA[opts.venue] : null, venue = extra || VENUES[opts.venue] ? opts.venue : "kalshi";
  const combo = Object.hasOwn(extra ? extra.combos : COMBOS, opts.combo || "") ? opts.combo : extra ? extra.first : "td";
  const id = `${venue}|${combo}`, current = scans[id];
  const age = current ? Date.now() - current.t : Infinity;
  const reusable = current && !current.failed && (current.done ? Date.now() - current.done < FRESH_MS : age < 300_000);
  if (!reusable) {
    const scan = { t: Date.now(), events: [], subs: new Set(), done: 0, failed: false };
    const emit = (e) => { scan.events.push(e); for (const s of scan.subs) s(e); };
    scan.promise = (extra ? extra.run : runScan)(emit, { ...opts, venue, combo }).catch((e) => { scan.failed = true; emit({ type: "error", text: e.message }); }).finally(() => { scan.done = Date.now(); });
    scans[id] = scan;
  }
  const scan = scans[id];
  scan.events.forEach(send);
  scan.subs.add(send);
  try { await scan.promise; } finally { scan.subs.delete(send); }
}
