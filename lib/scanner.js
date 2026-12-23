// SGP scanner: finds every triple-double combo an exchange (Kalshi or Polymarket US) offers, gets a live quote and each book's
// SGP price for the same legs, and streams them out as they arrive. The page does the EV math.
import { kalshiPlayers, kalshiConfigured, tripleDoubleLegs, comboQuote, kalshiGameUrl, kalshiComboUrl } from "./kalshi.js";
import { polymarketPlayers, polymarketConfigured, polymarketQuote, polymarketGameUrl } from "./polymarket.js";
import { SGP_BOOKS, bookLegs, gameKey, sgpPrice } from "./sgp.js";
import { players as espnPlayers } from "./espn.js";

// fee: taker fee per contract is fee x price x (1 - price)
export const VENUES = {
  kalshi: { configured: kalshiConfigured, players: (_games, o) => kalshiPlayers(o), quote: comboQuote, gameUrl: (p) => kalshiGameUrl(p.game), comboUrl: kalshiComboUrl, fee: 0.07 },
  polymarket: { configured: polymarketConfigured, players: polymarketPlayers, quote: polymarketQuote, gameUrl: polymarketGameUrl, comboUrl: () => null, fee: 0.11 },
};

const LIMIT_MS = 240_000; // Vercel stops the function at 300s
const FRESH_MS = 60_000; // visitors within a minute share one scan

/** Combos that at least one book can price, most likely first. */
export function buildRows(players, books, now = Date.now(), gameUrl = VENUES.kalshi.gameUrl) {
  const rows = [];
  for (const p of players) {
    const legs = tripleDoubleLegs(p);
    if (!legs) continue;
    const sgps = {};
    let start = null, chance = 0;
    for (const b of SGP_BOOKS) {
      const g = books[b]?.games?.[gameKey(p.game.date, p.game.away, p.game.home)];
      if (!g) continue;
      start ||= g.start;
      const found = legs.map((l) => g.players[p.key]?.[l.stat]?.[l.threshold - 0.5]);
      if (!found.every(Boolean)) continue;
      sgps[b] = found.map((f) => f.sgp);
      chance = Math.max(chance, found.reduce((x, f) => x * (f.p || 0), 1));
    }
    if (!Object.keys(sgps).length || Date.parse(start) <= now) continue;
    rows.push({ id: `${p.code}|${p.key}`, key: p.key, player: p.name, team: p.team, game: { ...p.game, code: p.code, start }, legs, sgps, chance, link: gameUrl(p) });
  }
  return rows.sort((a, b) => b.chance - a.chance);
}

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

export async function runScan(emit, { venue = "kalshi", fetchImpl = fetch, espn = espnPlayers, quoteOpts = {}, limitMs = LIMIT_MS } = {}) {
  const deadline = Date.now() + limitMs;
  const v = VENUES[venue];
  const feed = bookLegs({ fetchImpl });
  const [players, books, faces] = await Promise.all([feed.then((b) => v.players(pregameGames(b), { fetchImpl })), feed, espn([], "nba").catch(() => ({}))]);
  const rows = buildRows(players, books, Date.now(), v.gameUrl);
  const keyed = v.configured();
  emit({
    type: "rows", venue, keyed, fee: v.fee, updated_at: new Date().toISOString(),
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

  // One price per player first, then second and third opinions, so every row gets an EV early.
  const jobs = [];
  for (let n = 0; n < SGP_BOOKS.length; n++) for (const r of rows) { const b = Object.keys(r.sgps)[n]; if (b) jobs.push([r, b]); }
  const failed = {};
  const sgps = pool(jobs, 8, async ([r, book]) => {
    const s = failed[book] ? { error: failed[book] } : await sgpPrice(book, r.sgps[book], { fetchImpl, deadline });
    if (/plan/.test(s.error || "") && !failed[book]) { failed[book] = s.error; emit({ type: "book", book, error: s.error }); }
    emit({ type: "sgp", id: r.id, book, ...s });
  });
  await Promise.all([quotes, sgps]);
  emit({ type: "done", updated_at: new Date().toISOString() });
}

const scans = {}; // latest scan per exchange
/** Streams a scan to `send`, joining one already running (or finished in the last minute) instead of starting another. */
export async function streamScan(send, opts = {}) {
  const venue = VENUES[opts.venue] ? opts.venue : "kalshi";
  const current = scans[venue];
  const age = current ? Date.now() - current.t : Infinity;
  const reusable = current && !current.failed && (current.done ? Date.now() - current.done < FRESH_MS : age < 300_000);
  if (!reusable) {
    const scan = { t: Date.now(), events: [], subs: new Set(), done: 0, failed: false };
    const emit = (e) => { scan.events.push(e); for (const s of scan.subs) s(e); };
    scan.promise = runScan(emit, { ...opts, venue }).catch((e) => { scan.failed = true; emit({ type: "error", text: e.message }); }).finally(() => { scan.done = Date.now(); });
    scans[venue] = scan;
  }
  const scan = scans[venue];
  scan.events.forEach(send);
  scan.subs.add(send);
  try { await scan.promise; } finally { scan.subs.delete(send); }
}
