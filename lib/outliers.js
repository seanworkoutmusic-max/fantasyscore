// Fanatics outliers: single NBA/NFL player props where Fanatics pays far more than the other books.
import { normName, implied } from "./model.js";
import { liveGames, liveKey } from "./live.js";
import { remember } from "./remember.js";
import { curve, chances, bestMiddles } from "./middle.js";

export const TARGET = "fanatics";
// Bally Bet is left out on purpose: it runs on the same odds feed as BetRivers, so it isn't a separate opinion.
export const MARKET_BOOKS = ["draftkings", "fanduel", "betmgm", "caesars", "hard-rock", "betrivers", "thescore"];
export const LEAGUES = {
  nba: { "Player Points": "points", "Player Rebounds": "rebounds", "Player Assists": "assists", "Player Threes Made": "threes", "Player Steals": "steals", "Player Blocks": "blocks", "Player Blocks + Steals": "steals + blocks",
    "Player Points + Rebounds": "pts + reb", "Player Points + Assists": "pts + ast", "Player Rebounds + Assists": "reb + ast", "Player Points + Rebounds + Assists": "pts + reb + ast",
    "1st Quarter Player Points": "1Q points", "1st Quarter Player Rebounds": "1Q rebounds", "1st Quarter Player Assists": "1Q assists" },
  nfl: { "Player Touchdowns": "touchdowns", "Player Passing Yards": "pass yards", "Player Passing Touchdowns": "pass TDs", "Player Passing Completions": "completions", "Player Passing Attempts": "pass attempts",
    "Player Rushing Yards": "rush yards", "Player Rushing Attempts": "rush attempts", "Player Receiving Yards": "rec yards", "Player Receptions": "receptions" },
};
const TTL = 60_000;
// Books often hang slightly different lines. One a little harder to hit is still a fair test: if 5+ assists is 45% elsewhere, 4+ is more than that, and the gap is estimated.
const NEAR = { "Player Passing Yards": 10, "Player Rushing Yards": 5, "Player Receiving Yards": 5, "Player Points": 2, "Player Points + Rebounds": 2, "Player Points + Assists": 2, "Player Points + Rebounds + Assists": 2, "Player Rebounds + Assists": 1,
  "Player Rebounds": 1, "Player Assists": 1, "Player Threes Made": 1, "Player Receptions": 1, "Player Rushing Attempts": 2, "Player Passing Completions": 2, "Player Passing Attempts": 3 };
const STAT = { "Player Points": "pts", "Player Rebounds": "reb", "Player Assists": "ast", "Player Threes Made": "threes", "Player Steals": "stl", "Player Blocks": "blk", "Player Blocks + Steals": "sb", "Player Points + Rebounds": "pr", "Player Points + Assists": "pa", "Player Rebounds + Assists": "ra", "Player Points + Rebounds + Assists": "pra",
  "1st Quarter Player Points": "pts", "1st Quarter Player Rebounds": "reb", "1st Quarter Player Assists": "ast", "Player Touchdowns": "tds", "Player Passing Yards": "pass_yds", "Player Passing Touchdowns": "pass_tds", "Player Passing Completions": "cmp", "Player Passing Attempts": "att",
  "Player Rushing Yards": "rush_yds", "Player Rushing Attempts": "rush_att", "Player Receiving Yards": "rec_yds", "Player Receptions": "rec" };
// What a player has so far, to drop bets that are already decided.
const sum = (...ks) => (s) => ks.reduce((n, k) => n + (s[k] || 0), 0);
const SO_FAR = { "Player Touchdowns": sum("tds"), "Player Passing Yards": sum("pass_yds"), "Player Passing Touchdowns": sum("pass_tds"), "Player Passing Completions": sum("cmp"), "Player Passing Attempts": sum("att"),
  "Player Rushing Yards": sum("rush_yds"), "Player Rushing Attempts": sum("rush_att"), "Player Receiving Yards": sum("rec_yds"), "Player Receptions": sum("rec"),
  "Player Points": sum("pts"), "Player Rebounds": sum("reb"), "Player Assists": sum("ast"), "Player Threes Made": sum("threes"), "Player Steals": sum("stl"), "Player Blocks": sum("blk"), "Player Blocks + Steals": sum("stl", "blk"),
  "Player Points + Rebounds": sum("pts", "reb"), "Player Points + Assists": sum("pts", "ast"), "Player Rebounds + Assists": sum("reb", "ast"), "Player Points + Rebounds + Assists": sum("pts", "reb", "ast") };
const STALE = 60; // seconds: a live feed older than this isn't a fair comparison

export const decimal = (a) => (a > 0 ? 1 + a / 100 : 1 + 100 / -a);
export const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
/** Alternate lines are often posted on one side only, so the vig has to be assumed: about 9% near even money, up to about 20% on longshots. */
export const oneSidedVig = (p) => 0.05 + 0.17 * (1 - p) ** 2;
const toAm = (p) => (p >= 0.5 ? Math.round((-100 * p) / (1 - p)) : Math.round((100 * (1 - p)) / p));
const etDate = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

/** Opens the Fanatics app with this bet in the slip (the fanatics.onelink.me form works from a browser; fanaticssportsbook:// links don't). */
export function fanaticsLink(links) {
  for (const raw of [links?.desktop, links?.mobile]) {
    if (!raw) continue;
    try { // Fanatics' own app link: move its bet slip data over as is, so parlays keep every leg
      const q = new URL(raw).searchParams, slip = q.get("deep_link_sub1");
      if (slip && /selectionId/.test(slip)) return `https://fanatics.onelink.me/5kut?deep_link_value=${encodeURIComponent(q.get("deep_link_value") || "consume-betslip")}&deep_link_sub1=${encodeURIComponent(slip)}`;
    } catch { /* not a URL */ }
    let s = String(raw);
    for (let i = 0; i < 3; i++) { try { s = decodeURIComponent(s); } catch { break; } }
    const id = (k) => new RegExp(`${k}["']?\\s*[:=]\\s*["']?([\\w-]+)`, "i").exec(s)?.[1];
    const leg = { eventId: id("eventId"), marketId: id("marketId"), selectionId: id("selectionId") };
    if (leg.eventId && leg.marketId && leg.selectionId) return `https://fanatics.onelink.me/5kut?deep_link_value=consume-betslip&deep_link_sub1=${encodeURIComponent(JSON.stringify({ legs: [leg] }))}`;
  }
  return [links?.desktop, links?.mobile].find((l) => /^https:\/\//.test(l || "")) || null;
}

/** One Fanatics link that loads every leg, from each leg's own link. Null unless all of them are there. */
export function fanaticsParlayLink(allLinks) {
  const legs = allLinks.map((l) => { try { return JSON.parse(new URL(fanaticsLink(l)).searchParams.get("deep_link_sub1")).legs[0]; } catch { return null; } });
  if (!legs.length || !legs.every((l) => l?.eventId && l.marketId && l.selectionId)) return null;
  return `https://fanatics.onelink.me/5kut?deep_link_value=consume-betslip&deep_link_sub1=${encodeURIComponent(JSON.stringify({ legs }))}`;
}

/** One book's feed -> { "date|away|home|player|market|line": { over, under, ...info } } */
export function parseBook(d, league, keepLinks = false, now = Date.now(), live = false) {
  const out = {}, markets = LEAGUES[league];
  for (const e of d.events || []) {
    if (!e.date || (live ? !e.live : e.live || Date.parse(e.date) <= now)) continue;
    const away = e.teams?.away, home = e.teams?.home, g = `${etDate(e.date)}|${away?.name}|${home?.name}`;
    for (const o of e.odds || []) {
      if (!(o.market in markets)) continue;
      const sel = o.selection || {}, name = o.player?.name || sel.name, price = Number(String(o.price ?? "").replace("+", ""));
      const side = { Over: "over", Yes: "over", Under: "under", No: "under" }[sel.side];
      if (!side || !name || !(Math.abs(price) >= 100)) continue;
      const line = sel.line == null ? 0.5 : Number(sel.line);
      const slot = (out[`${g}|${normName(name)}|${o.market}|${line}`] ||= { player: name, market: o.market, line, team: o.player?.team?.abbreviation || null,
        game: { away: away?.abbreviation || away?.name, home: home?.abbreviation || home?.name, start: e.date } });
      slot[side] = price;
      slot[side + "Link"] = keepLinks ? fanaticsLink(o.links) : [o.links?.desktop, o.links?.mobile].find((l) => /^https:/.test(l || "")) || null;
    }
  }
  return out;
}

/** Fanatics props that beat every other book posting the exact same line, with EV against the no-vig market median.
 *  A book without that line counts through its closest slightly harder one. Rows also carry the best middle, if there is one.
 *  live: assumes more vig, and drops bets that are already decided. box: liveGames(). */
export function findOutliers(feeds, league, { live = false, box = null } = {}) {
  const rows = [], alts = {}; // alts[book]["date|away|home|player|market"] = [lines]
  for (const b of MARKET_BOOKS) { const at = (alts[b] = {}); for (const [k, m] of Object.entries(feeds[b] || {})) (at[k.slice(0, k.lastIndexOf("|"))] ||= []).push(m); }
  for (const [key, f] of Object.entries(feeds[TARGET] || {})) {
    const [date, away, home, who] = key.split("|"), score = live ? box?.[liveKey(league, date, away, home)] : null, stats = score?.players?.[who];
    const has = stats && SO_FAR[f.market] ? SO_FAR[f.market](stats) : null;
    if (has != null && has > f.line) continue; // already hit
    const base = key.slice(0, key.lastIndexOf("|")), stat = STAT[f.market];
    for (const side of ["over", "under"]) {
      const price = f[side], other = side === "over" ? "under" : "over";
      if (price == null) continue;
      const books = {}, lines = {}, fair = [];
      for (const b of MARKET_BOOKS) {
        let m = feeds[b]?.[key];
        if (m?.[side] == null && NEAR[f.market]) {
          const harder = (x) => (side === "over" ? x.line - f.line : f.line - x.line);
          m = (alts[b][base] || []).filter((x) => x[side] != null && harder(x) > 0 && harder(x) <= NEAR[f.market]).sort((x, y) => harder(x) - harder(y))[0];
          if (m) lines[b] = m.line;
        }
        if (m?.[side] == null) continue;
        books[b] = m[side];
        const p = implied(m[side]);
        let chance = m[other] != null ? p / (p + implied(m[other])) : p / (1 + oneSidedVig(p) * (live ? 1.35 : 1));
        // On longshots the gap is too rough to estimate, so the harder line's chance is used as is.
        if (lines[b] != null && chance > 0.15) { const over = curve(stat, side === "over" ? chance : 1 - chance, m.line, has), at = over?.(f.line); if (at != null) chance = Math.max(chance, side === "over" ? at : 1 - at); }
        fair.push(chance);
      }
      const n = fair.length;
      if (n < 2) continue;
      const same = Object.keys(books).filter((b) => lines[b] == null), next = (same.length ? same : Object.keys(books)).map((b) => books[b]).sort((a, b) => decimal(b) - decimal(a))[0];
      const p = median(fair), ev = p * decimal(price) - 1;
      if (ev <= 0 || (same.length && decimal(price) <= decimal(next)) || (live && (p > 0.93 || p < 0.02))) continue;
      const [middle] = bestMiddles(stat, side, f.line, implied(price), MARKET_BOOKS.flatMap((b) => (alts[b][base] || []).filter((x) => x[other] != null).map((x) => ({ b, l: x.line, o: x[other], c: implied(x[other]), k: x[other + "Link"] }))), chances([{ line: f.line, p: side === "over" ? p : 1 - p }, ...MARKET_BOOKS.flatMap((b) => (alts[b][base] || []).filter((x) => x.line !== f.line && x.over != null && x.under != null).map((x) => ({ line: x.line, p: implied(x.over) / (implied(x.over) + implied(x.under)) })))], (q, l) => curve(stat, q, l, has)));
      rows.push({ id: `${key}|${side}`, league, player: f.player, team: f.team, game: live ? { ...f.game, live: true, clock: score?.clock, away_score: score?.away_score, home_score: score?.home_score } : f.game, prop: LEAGUES[league][f.market], line: f.line, side, price, books, n, next,
        fair: +p.toFixed(5), fair_odds: toAm(p), ev: +ev.toFixed(4), beats: +(decimal(price) / decimal(next) - 1).toFixed(4), link: f[side + "Link"] || null, lines, ...(middle ? { middle } : {}), ...(live ? { has } : {}) });
    }
  }
  return rows.sort((a, b) => b.ev - a.ev);
}

const memo = new Map(), running = new Map();
export async function outliers(league, { fetchImpl = fetch, ttl = TTL } = {}) {
  const hit = memo.get(league);
  if (hit && Date.now() - hit.t < ttl) return hit.v;
  if (!running.has(league)) running.set(league, load(league, fetchImpl).then((v) => { memo.set(league, { t: Date.now(), v }); return v; }).finally(() => running.delete(league)));
  return running.get(league);
}
async function load(league, fetchImpl) {
  const key = (process.env.ODDSBLAZE_API_KEY || "").trim();
  if (!key) throw new Error("ODDSBLAZE_API_KEY is not set in Vercel");
  const feeds = {}, status = {}, todo = [TARGET, ...MARKET_BOOKS];
  // Feeds run to several MB each, so three at a time keeps memory down.
  await Promise.all([0, 1, 2].map(async () => {
    for (let b; (b = todo.shift());) {
      try {
        const r = await fetchImpl(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: b, league, market: Object.keys(LEAGUES[league]).join(","), live: "false" })}`, { signal: AbortSignal.timeout(30_000) });
        if (!r.ok) { status[b] = `HTTP ${r.status}`; continue; }
        feeds[b] = parseBook(await r.json(), league, b === TARGET);
        status[b] = Object.keys(feeds[b]).length;
      } catch { status[b] = "no response"; } // the error text could hold the URL, which has the key
    }
  }));
  if (!feeds[TARGET]) throw new Error(`Fanatics odds didn't load from OddsBlaze (${status[TARGET]})`);
  return { league, rows: findOutliers(feeds, league).slice(0, 250), books: status, updated_at: new Date().toISOString() };
}

const mem = {}, liveMemo = {};
/** The same search on games in progress, shared by visitors for 4 seconds. Asks for no odds when no game is on. */
export function liveOutliers(league, opts = {}) {
  const hit = liveMemo[league];
  if (hit && Date.now() - hit.t < 4000) return hit.v;
  const v = findLive(league, { mem, ...opts }), mine = (liveMemo[league] = { t: Date.now(), v });
  v.catch(() => { if (liveMemo[league] === mine) delete liveMemo[league]; });
  return v;
}
export async function findLive(league, { fetchImpl = fetch, scores = liveGames, mem = {} } = {}) {
  const t0 = Date.now(), key = (process.env.ODDSBLAZE_API_KEY || "").trim();
  if (!key) throw new Error("ODDSBLAZE_API_KEY is not set in Vercel");
  const box = await scores({ fetchImpl, league }).catch(() => null), done = (x) => ({ league, live: true, games: box ? Object.keys(box).length : null, rows: [], books: {}, lag: {}, ...x, took: Date.now() - t0, updated_at: new Date().toISOString() });
  if (box && !Object.keys(box).length) return done({});
  const feeds = {}, books = {}, lag = {};
  await Promise.all([TARGET, ...MARKET_BOOKS].map(async (b) => {
    try {
      // An outage reuses the last good answer for up to 20 seconds, so it doesn't look like lines being pulled.
      const got = await remember(mem, `${league}|${b}`, 4000, 20_000, async () => {
        const r = await fetchImpl(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: b, league, market: Object.keys(LEAGUES[league]).join(","), live: "true" })}`, { signal: AbortSignal.timeout(8000) });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const d = await r.json();
        return { at: Date.parse(d.updated) || null, feed: parseBook(d, league, b === TARGET, Date.now(), true) };
      });
      if (got.at) lag[b] = Math.max(0, Math.round((Date.now() - got.at) / 1000));
      books[b] = Object.keys(got.feed).length;
      if (!(lag[b] > STALE)) feeds[b] = got.feed; else books[b] = `${lag[b]}s old`;
    } catch (e) { books[b] = /^HTTP \d+$/.test(e.message) ? e.message : "no response"; } // other error text could hold the URL, which has the key
  }));
  if (lag[TARGET] > STALE) return done({ books, lag }); // too far behind to trust: show no plays instead of leaving old ones up
  if (!feeds[TARGET]) throw new Error(`Fanatics live odds didn't load from OddsBlaze (${books[TARGET]})`);
  return done({ rows: findOutliers(feeds, league, { live: true, box }).slice(0, 150), books, lag });
}
