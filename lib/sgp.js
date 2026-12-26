// Sportsbook same-game-parlay prices from OddsBlaze (each book's own SGP price for the exact legs).
import { normName } from "./model.js";
import { teamCode } from "./kalshi.js";
import { fanaticsLink } from "./outliers.js";

export const SGP_BOOKS = ["draftkings", "fanduel", "betmgm", "fanatics"];
const MARKETS = { "Player Points": "pts", "Player Rebounds": "reb", "Player Assists": "ast", "Player Rebounds + Assists": "ra" };
export const ALL_MARKETS = { ...MARKETS, "Player Points + Rebounds": "pr", "Player Points + Assists": "pa", "Player Points + Rebounds + Assists": "pra", "Player Threes Made": "threes", "Player Steals": "stl", "Player Blocks": "blk" };
const KEY = () => (process.env.ODDSBLAZE_API_KEY || "").trim();
const PER_MIN = () => Number(process.env.SGP_PER_MIN) || 29; // OddsBlaze's $299 plan allows 30 SGP requests a minute
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const implied = (a) => { const n = Number(String(a).replace("+", "")); return !n ? null : n > 0 ? 100 / (n + 100) : -n / (-n + 100); };
const etDate = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
export const gameKey = (date, away, home) => `${date}|${away}|${home}`;

/** One book's OddsBlaze feed -> { gameKey: { start, players: { key: { pts: { 9.5: { sgp, p } } } } } } (Overs only). */
export function parseLegs(d, markets = MARKETS, live = false) {
  const games = {};
  for (const e of d.events || []) {
    if (Boolean(e.live) !== live || !e.date) continue;
    const g = (games[gameKey(etDate(e.date), teamCode(e.teams?.away?.name), teamCode(e.teams?.home?.name))] ||= { start: e.date, players: {} });
    for (const o of e.odds || []) {
      const stat = markets[o.market], sel = o.selection || {};
      const name = o.player?.name || sel.name;
      if (!stat || !name || !o.sgp || sel.side !== "Over" || sel.line == null) continue;
      ((g.players[normName(name)] ||= { name })[stat] ||= {})[Number(sel.line)] = { sgp: o.sgp, p: implied(o.price), links: o.links };
    }
  }
  return games;
}

/** { book: { games } | { error } } */
export async function bookLegs({ fetchImpl = fetch, books = SGP_BOOKS, markets = MARKETS, live = false } = {}) {
  if (!KEY()) throw new Error("ODDSBLAZE_API_KEY is not set in Vercel");
  const res = await Promise.all(books.map(async (book) => {
    try {
      const r = await fetchImpl(`https://odds.oddsblaze.com/?${new URLSearchParams({ key: KEY(), sportsbook: book, league: "nba", market: Object.keys(markets).join(","), live: String(live) })}`, { signal: AbortSignal.timeout(25_000) });
      if (!r.ok) return { error: r.status === 401 || r.status === 403 ? "not on your OddsBlaze plan" : `HTTP ${r.status}` };
      return { games: parseLegs(await r.json(), markets, live) };
    } catch { return { error: "no response" }; } // the error text could contain the URL, which holds the key
  }));
  return Object.fromEntries(books.map((b, i) => [b, res[i]]));
}

// At most PER_MIN SGP requests in any 60 seconds, per warm instance.
let calls = [], urgent = 0; // live scans running: pregame requests wait for them
export const resetLimiter = () => { calls = []; urgent = 0; };
export const holdPregame = () => { urgent++; let on = true; return () => { if (on) { on = false; urgent = Math.max(0, urgent - 1); } }; };
/** Takes n requests at once, so one player's prices all go out together. False if that can't happen before the deadline. */
export async function takeSlots(n, deadline) {
  for (;;) {
    const now = Date.now(); calls = calls.filter((t) => now - t < 60_000);
    if (now >= deadline) return false;
    if (calls.length + n <= Math.max(PER_MIN(), n)) { for (let i = 0; i < n; i++) calls.push(now); return true; }
    const wait = 60_050 - (now - calls[Math.min(calls.length - 1, calls.length + n - PER_MIN() - 1)]);
    if (now + wait >= deadline) return false;
    await sleep(wait);
  }
}
async function slot(deadline) {
  for (;;) {
    const now = Date.now();
    if (urgent && now < deadline) { await sleep(Math.min(500, deadline - now)); continue; }
    calls = calls.filter((t) => now - t < 60_000);
    if (now >= deadline) return false;
    if (calls.length < PER_MIN()) { calls.push(now); return true; }
    const wait = 60_050 - (now - calls[0]);
    if (now + wait >= deadline) return false;
    await sleep(wait);
  }
}

const prices = new Map(); // book + legs -> { t, v }; books' SGP prices are reused for 3 minutes
/** { odds: +1100, link } · { none: true } if the book won't price it · { late: true } if time ran out · { error } */
export async function sgpPrice(book, sgps, { fetchImpl = fetch, deadline = Date.now() + 60_000, fresh = 180_000, taken = false } = {}) {
  const k = `${book}|${sgps.join("|")}`, hit = prices.get(k);
  if (hit && Date.now() - hit.t < fresh) return hit.v;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!(taken && !attempt) && !(await (taken ? takeSlots(1, deadline) : slot(deadline)))) return { late: true };
    let r;
    try {
      r = await fetchImpl(`https://${book}.sgp.oddsblaze.com/?${new URLSearchParams({ key: KEY() })}`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sgps), signal: AbortSignal.timeout(20_000) });
    } catch { return { error: "no response" }; }
    if (r.status === 429) { await sleep(2000 * (attempt + 1)); continue; }
    if (r.status === 401 || r.status === 403) return { error: "SGP prices aren't on your OddsBlaze plan" };
    const d = await r.json().catch(() => ({}));
    const odds = Number(String(d.price ?? "").replace("+", ""));
    if (!r.ok && ![404, 409, 422].includes(r.status)) return { error: `HTTP ${r.status}` };
    const link = book === "fanatics" ? fanaticsLink(d.links) : [d.links?.desktop, d.links?.mobile].find((l) => /^https:\/\//.test(l || "")) || null;
    const v = r.ok && Math.abs(odds) >= 100 ? { odds, link } : { none: true, why: `${r.status} ${String(d.message || d.error || "no price in the reply")}`.replaceAll(KEY(), "***").slice(0, 160) };
    prices.set(k, { t: Date.now(), v });
    return v;
  }
  return { error: "rate limited" };
}
export const clearPrices = () => prices.clear();
