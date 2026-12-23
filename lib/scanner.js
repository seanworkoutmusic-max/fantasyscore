// Kalshi SGP scanner: finds every triple-double combo Kalshi offers, gets a live Kalshi quote and each book's
// SGP price for the same legs, and streams them out as they arrive. The page does the EV math.
import { kalshiPlayers, kalshiConfigured, tripleDoubleLegs, comboQuote, kalshiGameUrl, kalshiComboUrl } from "./kalshi.js";
import { SGP_BOOKS, bookLegs, gameKey, sgpPrice } from "./sgp.js";
import { players as espnPlayers } from "./espn.js";

const LIMIT_MS = 240_000; // Vercel stops the function at 300s
const FRESH_MS = 60_000; // visitors within a minute share one scan

/** Kalshi combos that at least one book can price, most likely first. */
export function buildRows(players, books, now = Date.now()) {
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
    rows.push({ id: `${p.code}|${p.key}`, key: p.key, player: p.name, team: p.team, game: { ...p.game, code: p.code, start }, legs, sgps, chance, link: kalshiGameUrl(p.game) });
  }
  return rows.sort((a, b) => b.chance - a.chance);
}

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

export async function runScan(emit, { fetchImpl = fetch, espn = espnPlayers, quoteOpts = {}, limitMs = LIMIT_MS } = {}) {
  const deadline = Date.now() + limitMs;
  const [players, books, faces] = await Promise.all([kalshiPlayers({ fetchImpl }), bookLegs({ fetchImpl }), espn([], "nba").catch(() => ({}))]);
  const rows = buildRows(players, books);
  const kalshi = kalshiConfigured();
  emit({
    type: "rows", kalshi, updated_at: new Date().toISOString(),
    books: Object.fromEntries(SGP_BOOKS.map((b) => [b, books[b].error || "ok"])),
    rows: rows.map((r) => ({ id: r.id, player: r.player, team: r.team, photo: faces[r.key]?.photo || null, game: r.game, link: r.link,
      legs: r.legs.map(({ stat, threshold }) => ({ stat, threshold })), books: Object.keys(r.sgps) })),
  });

  let keyBad = false;
  const quotes = !kalshi ? null : pool(rows, 5, async (r) => {
    if (keyBad || Date.now() > deadline) return emit({ type: "kalshi", id: r.id, price: null });
    try {
      const q = await comboQuote(r.legs, { fetchImpl, ...quoteOpts });
      emit({ type: "kalshi", id: r.id, ...q, link: kalshiComboUrl(q.ticker, r.game) });
    }
    catch (e) {
      const auth = e.auth || /KALSHI_PRIVATE_KEY/.test(e.message);
      if (auth && !keyBad) { keyBad = true; emit({ type: "notice", text: e.message }); }
      emit({ type: "kalshi", id: r.id, price: null, error: e.message });
    }
  });

  // One price per player first, then second and third opinions, so every row gets an EV early.
  const jobs = [];
  for (let n = 0; n < SGP_BOOKS.length; n++) for (const r of rows) { const b = Object.keys(r.sgps)[n]; if (b) jobs.push([r, b]); }
  const failed = {};
  const sgps = pool(jobs, 8, async ([r, book]) => {
    const v = failed[book] ? { error: failed[book] } : await sgpPrice(book, r.sgps[book], { fetchImpl, deadline });
    if (/plan/.test(v.error || "") && !failed[book]) { failed[book] = v.error; emit({ type: "book", book, error: v.error }); }
    emit({ type: "sgp", id: r.id, book, ...v });
  });
  await Promise.all([quotes, sgps]);
  emit({ type: "done", updated_at: new Date().toISOString() });
}

let current = null;
/** Streams a scan to `send`, joining one already running (or finished in the last minute) instead of starting another. */
export async function streamScan(send, opts) {
  const age = current ? Date.now() - current.t : Infinity;
  const reusable = current && !current.failed && (current.done ? Date.now() - current.done < FRESH_MS : age < 300_000);
  if (!reusable) {
    const scan = { t: Date.now(), events: [], subs: new Set(), done: 0, failed: false };
    const emit = (e) => { scan.events.push(e); for (const s of scan.subs) s(e); };
    scan.promise = runScan(emit, opts).catch((e) => { scan.failed = true; emit({ type: "error", text: e.message }); }).finally(() => { scan.done = Date.now(); });
    current = scan;
  }
  const scan = current;
  scan.events.forEach(send);
  scan.subs.add(send);
  try { await scan.promise; } finally { scan.subs.delete(send); }
}
