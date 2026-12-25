// Past prices for one side of a player prop. Kalshi comes from its one-minute candles. Sportsbooks come from OddsBlaze's line history
// if the plan has it, otherwise from what this site saved while Smart Money was open (oddslog.js).
import { BOOKS } from "./builder.js";
import { kalshiCandles } from "./kalshi.js";
import { toAm } from "./novig.js";
import { readOdds } from "./oddslog.js";
import { readLines } from "./linelog.js";

const HOURS = 24;
let noPlan = 0; // when OddsBlaze last said the plan has no history
export const resetPlan = () => { noPlan = 0; };

/** [[ms, value], ...] in time order, repeats dropped, cut to `since` with the value standing at that moment kept as the first point. */
export function trimSeries(points, since) {
  const out = [];
  let before = null;
  for (const [t, v] of points.slice().sort((a, b) => a[0] - b[0])) {
    if (t <= since) before = [since, v];
    else { if (before) { out.push(before); before = null; } if (!out.length || String(out.at(-1)[1]) !== String(v)) out.push([t, v]); }
  }
  if (before) out.push(before);
  return out;
}

/** OddsBlaze history reply -> [[ms, odds or null while the book had it locked], ...] */
export function parseEntries(d) {
  const e = Array.isArray(d) ? d[0] : d;
  return (e?.entries || []).map((x) => {
    const n = Number(String(x.price ?? "").replace("+", "")), t = Number(x.timestamp) || Date.parse(x.timestamp);
    return [t, !x.locked && Math.abs(n) >= 100 ? n : null];
  }).filter(([t]) => t > 0);
}

/** Kalshi candles -> { price, fair }: what the side cost to buy, and the middle of bid and ask. */
export function parseCandles(candles, side) {
  const price = [], fair = [];
  const close = (x) => { const v = x?.close_dollars ?? x?.close; return v == null ? null : Number(v); };
  for (const c of candles || []) {
    const bid = close(c.yes_bid), ask = close(c.yes_ask), t = c.end_period_ts * 1000;
    const wide = bid != null && ask != null && ask - bid > 0.25; // nobody is really trading here
    const buy = side === "over" ? ask : bid == null ? null : 1 - bid;
    price.push([t, !wide && buy > 0.005 && buy < 0.995 ? toAm(buy) : null]);
    const mid = !wide && bid > 0 && ask < 1 && ask > 0 ? (bid + ask) / 2 : null;
    fair.push([t, mid == null ? null : +(side === "over" ? mid : 1 - mid).toFixed(4)]);
  }
  return { price, fair };
}

/** ids: { fanatics: "<OddsBlaze odds id>", ... } */
export async function propHistory({ id = null, bet = null, ids = {}, ticker = null, side = "over" }, { fetchImpl = fetch, now = Date.now(), read = readOdds, lines = readLines } = {}) {
  const key = (process.env.ODDSBLAZE_API_KEY || "").trim(), since = now - HOURS * 3600_000, books = {}, failed = [];
  let fair = [];
  await Promise.all([
    ...(now - noPlan < 3600_000 ? [] : Object.entries(ids)).filter(([b]) => BOOKS.includes(b)).map(async ([b, id]) => {
      try {
        const r = await fetchImpl(`https://historical.oddsblaze.com/?key=${encodeURIComponent(key)}&id=${encodeURIComponent(id)}&time_series&locked`, { signal: AbortSignal.timeout(12_000) });
        if (r.status === 400 && /invalid plan/i.test(await r.clone().text())) { noPlan = now; return; }
        if (!r.ok) throw new Error(`HTTP ${r.status} ${(await r.text().catch(() => "")).replace(/\s+/g, " ")}`);
        const s = trimSeries(parseEntries(await r.json()), since);
        if (s.length) books[b] = s;
      } catch (e) { failed.push(`${b}: ${String(e.message).replaceAll(key || "\0", "***").slice(0, 200)}`); }
    }),
    ticker && (async () => {
      try {
        const c = parseCandles(await kalshiCandles(ticker, { start: since, end: now, fetchImpl }), side);
        books.kalshi = trimSeries(c.price, since); fair = trimSeries(c.fair, since);
      } catch (e) { failed.push("kalshi: " + String(e.message).slice(0, 80)); }
    })(),
  ]);
  if (id) try { for (const [b, s] of Object.entries(await read(id))) if (!books[b]) { const cut = trimSeries(s, since); if (cut.length) books[b] = cut; } } catch (e) { failed.push("saved: " + String(e.message).slice(0, 80)); }
  if (bet) try {
    const all = await lines(bet), [d, a, h, who, stat, line, s] = bet.split("|"), n = Number(line) + 0.5;
    if (who && ["pts", "reb", "ast", "ra", "pr", "pa", "pra", "threes", "stl", "blk"].includes(stat) && Number.isInteger(n)) for (const [b, x] of Object.entries(await read([d, a, h, who, stat, n, s === "u" ? "under" : "over"].join("|")).catch(() => ({})))) all[b] = [...(all[b] || []), ...x]; // Smart Money saves NBA props more often
    for (const [b, x] of Object.entries(all)) if (!books[b]) { const cut = trimSeries(x, since); if (cut.length) books[b] = cut; }
  } catch (e) { failed.push("saved: " + String(e.message).slice(0, 80)); }
  return { books, fair, failed, updated_at: new Date(now).toISOString() };
}
