// NBA double-double odds from OddsBlaze, by book, and a parlay pricer.
// Legs in different games are multiplied at each book; legs in the same game are priced
// with OddsBlaze's same-game-parlay endpoint, so the book's own correlation is included.
import { devig, implied, normName, ONE_SIDED_VIG } from "./model.js";

const ODDS = "https://odds.oddsblaze.com/";
export const DD_BOOKS = (process.env.DD_BOOKS || "draftkings,fanduel,betmgm,caesars,fanatics,hard-rock")
  .split(",").map((s) => s.trim()).filter(Boolean);
const apiKey = () => (process.env.ODDSBLAZE_API_KEY || "").trim();
const num = (p) => Number(String(p).replace("+", ""));

export const toDec = (a) => (a > 0 ? 1 + a / 100 : 1 + 100 / -a);
export const toAm = (d) => (d >= 2 ? Math.round((d - 1) * 100) : Math.round(-100 / (d - 1)));
/** Full-game player double-double markets only (not triple-doubles, halves or quarters). */
export const isDD = (m) => /double[\s-]?double/i.test(m || "") && !/triple|1st|2nd|first|half|quarter|team/i.test(m || "");

function sideOf(o) {
  const s = String(o.selection?.side || "").toLowerCase();
  if (s === "yes" || s === "over") return "yes";
  if (s === "no" || s === "under") return "no";
  if (/\byes$|\bover\b/i.test(o.name || "")) return "yes";
  if (/\bno$|\bunder\b/i.test(o.name || "")) return "no";
  return null;
}
const abbr = (t) => t?.abbreviation || t?.name || "";
function teamOf(o, e) {
  const t = o.player?.team;
  const name = typeof t === "string" ? t : t?.abbreviation || t?.name || "";
  const { away, home } = e.teams || {};
  for (const side of [away, home]) if (side && [side.name, side.abbreviation].filter(Boolean).some((x) => x.toLowerCase() === name.toLowerCase())) return abbr(side);
  return name;
}

/** Double-double prices from one book's OddsBlaze response. */
export function parseBook(book, d) {
  const rows = [];
  for (const e of d?.events || []) {
    const event = { id: String(e.id), away: abbr(e.teams?.away), home: abbr(e.teams?.home), start: e.date || null };
    for (const o of e.odds || []) {
      if (!isDD(o.market) || o.price == null) continue;
      const side = sideOf(o);
      const player = o.player?.name || String(o.selection?.name || o.name || "").replace(/\s+(yes|no|over|under).*$/i, "");
      if (!side || !player) continue;
      rows.push({ book, key: normName(player), player, team: teamOf(o, e), event, side, price: num(o.price), sgp: o.sgp || null,
        link: o.links?.mobile || o.links?.desktop || null });
    }
  }
  return rows;
}

/** One row per player: each book's Yes (and No) price, the best Yes, and a no-vig fair chance. */
export function buildBoard(rows) {
  const by = new Map();
  for (const r of rows) {
    const id = `${r.key}|${r.event.id}`;
    const p = by.get(id) || { id, key: r.key, player: r.player, team: r.team, event: r.event, books: {} };
    const b = (p.books[r.book] ||= {});
    b[r.side] = r.price;
    if (r.side === "yes") { b.sgp = r.sgp; b.link = r.link; }
    if (!p.team && r.team) p.team = r.team;
    by.set(id, p);
  }
  const players = [];
  for (const p of by.values()) {
    const yes = Object.entries(p.books).filter(([, b]) => b.yes != null);
    if (!yes.length) continue;
    const two = yes.filter(([, b]) => b.no != null).map(([, b]) => devig(b.yes, b.no));
    const fair = two.length ? two.reduce((a, x) => a + x, 0) / two.length
      : yes.reduce((a, [, b]) => a + implied(b.yes), 0) / yes.length / ONE_SIDED_VIG;
    const [bestBook, best] = yes.reduce((m, x) => (x[1].yes > m[1].yes ? x : m));
    for (const b of Object.values(p.books)) delete b.sgp; // kept server-side only (see priceParlay)
    players.push({ ...p, fair: +fair.toFixed(4), fair_odds: toAm(1 / fair), fair_est: !two.length, best: { book: bestBook, price: best.yes } });
  }
  players.sort((a, b) => String(a.event.start).localeCompare(String(b.event.start)) || b.fair - a.fair);
  return players;
}

const cache = { t: 0, v: null };
/** All books' double-double prices, cached for 3 minutes per warm instance. */
export async function ddOdds({ fetchImpl = fetch, ttl = 180_000 } = {}) {
  if (cache.v && Date.now() - cache.t < ttl) return cache.v;
  if (!apiKey()) throw new Error("ODDSBLAZE_API_KEY is not set");
  const status = {};
  const results = await Promise.all(DD_BOOKS.map(async (book) => {
    try {
      const r = await fetchImpl(`${ODDS}?${new URLSearchParams({ key: apiKey(), sportsbook: book, league: "nba", market_contains: "Double", live: "false" })}`);
      status[book] = r.status;
      return r.ok ? parseBook(book, await r.json()) : [];
    } catch (e) { status[book] = "error"; return []; }
  }));
  const rows = results.flat();
  const players = buildBoard(rows);
  const sgp = new Map(rows.filter((r) => r.side === "yes" && r.sgp).map((r) => [`${r.key}|${r.event.id}|${r.book}`, r.sgp]));
  cache.v = { updated_at: new Date().toISOString(), books: DD_BOOKS, status, players, sgp };
  cache.t = Date.now();
  return cache.v;
}
export const clearCache = () => { cache.v = null; cache.t = 0; };

/** One book's same-game-parlay price for these sgp strings, or null if it won't combine them. */
async function sgpQuote(book, sgps, fetchImpl) {
  try {
    const r = await fetchImpl(`https://${book}.sgp.oddsblaze.com/?key=${encodeURIComponent(apiKey())}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sgps) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.price == null) return { error: d.message || `HTTP ${r.status}` };
    return { price: num(d.price), link: d.links?.mobile || d.links?.desktop || null };
  } catch (e) { return { error: e.message }; }
}

/**
 * Price a double-double parlay. ids are board player ids ("name|eventId").
 * Returns each book's price (multiplied across games, SGP within a game), the fair price, and the best book.
 */
export async function priceParlay(ids, { board, fetchImpl = fetch } = {}) {
  board ||= await ddOdds({ fetchImpl });
  const legs = [...new Set(ids)].map((id) => board.players.find((p) => p.id === id)).filter(Boolean);
  if (legs.length < 2) throw new Error("Pick at least 2 players that are still on the board");
  const games = {};
  for (const l of legs) (games[l.event.id] ||= []).push(l);
  const groups = Object.values(games);

  const books = await Promise.all(board.books.map(async (book) => {
    if (!legs.every((l) => l.books[book]?.yes != null)) return { book, odds: null, note: "Not every leg is posted" };
    let dec = 1, mult = 1, sgp = false, link = null;
    for (const g of groups) {
      const gMult = g.reduce((d, l) => d * toDec(l.books[book].yes), 1);
      mult *= gMult;
      if (g.length === 1) { dec *= gMult; continue; }
      const s = g.map((l) => board.sgp.get(`${l.key}|${l.event.id}|${book}`));
      if (s.some((x) => !x)) return { book, odds: null, note: "No same-game parlay id" };
      const q = await sgpQuote(book, s, fetchImpl);
      if (q.price == null) return { book, odds: null, note: q.error === "Cannot be combined" ? "Won't combine these" : "No same-game price" };
      dec *= toDec(q.price); sgp = true;
      if (groups.length === 1) link = q.link;
    }
    return { book, odds: toAm(dec), decimal: +dec.toFixed(2), multiplied: toAm(mult), sgp, link };
  }));

  // Fair chance: product of each leg's no-vig chance, then each same-game group is scaled by the
  // average correlation the books priced into it (their SGP price vs their legs multiplied).
  let fair = legs.reduce((p, l) => p * l.fair, 1);
  const priced = books.filter((b) => b.odds != null && b.sgp);
  const corr = priced.length ? priced.reduce((a, b) => a + toDec(b.multiplied) / toDec(b.odds), 0) / priced.length : 1;
  fair *= corr;
  const ok = books.filter((b) => b.odds != null).sort((a, b) => b.decimal - a.decimal);
  return {
    legs: legs.map((l) => ({ id: l.id, player: l.player, team: l.team, event: l.event, fair: l.fair })),
    same_game: groups.some((g) => g.length > 1),
    correlation: +corr.toFixed(3),
    fair: +fair.toFixed(5), fair_odds: toAm(1 / fair), fair_multiplier: +(1 / fair).toFixed(2),
    best: ok[0] ? { book: ok[0].book, odds: ok[0].odds } : null,
    books: [...ok, ...books.filter((b) => b.odds == null)],
  };
}
