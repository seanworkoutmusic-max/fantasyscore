// Fanatics outliers: single NBA/NFL player props where Fanatics pays far more than the other books.
import { normName, implied } from "./model.js";

export const TARGET = "fanatics";
// Bally Bet is left out on purpose: it runs on the same odds feed as BetRivers, so it isn't a separate opinion.
export const MARKET_BOOKS = ["draftkings", "fanduel", "betmgm", "caesars", "hard-rock", "betrivers", "thescore"];
export const LEAGUES = {
  nba: { "Player Points": "points", "Player Rebounds": "rebounds", "Player Assists": "assists", "Player Threes Made": "threes", "Player Steals": "steals", "Player Blocks": "blocks",
    "Player Points + Rebounds": "pts + reb", "Player Points + Assists": "pts + ast", "Player Rebounds + Assists": "reb + ast", "Player Points + Rebounds + Assists": "pts + reb + ast",
    "1st Quarter Player Points": "1Q points", "1st Quarter Player Rebounds": "1Q rebounds", "1st Quarter Player Assists": "1Q assists" },
  nfl: { "Player Touchdowns": "touchdowns", "Player Passing Yards": "pass yards", "Player Passing Touchdowns": "pass TDs", "Player Passing Completions": "completions", "Player Passing Attempts": "pass attempts",
    "Player Rushing Yards": "rush yards", "Player Rushing Attempts": "rush attempts", "Player Receiving Yards": "rec yards", "Player Receptions": "receptions" },
};
const TTL = 60_000;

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
export function parseBook(d, league, keepLinks = false, now = Date.now()) {
  const out = {}, markets = LEAGUES[league];
  for (const e of d.events || []) {
    if (e.live || !e.date || Date.parse(e.date) <= now) continue;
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
      if (keepLinks) slot[side + "Link"] = fanaticsLink(o.links);
    }
  }
  return out;
}

/** Fanatics props that beat every other book posting the exact same line, with EV against the no-vig market median. */
export function findOutliers(feeds, league) {
  const rows = [];
  for (const [key, f] of Object.entries(feeds[TARGET] || {})) {
    for (const side of ["over", "under"]) {
      const price = f[side], other = side === "over" ? "under" : "over";
      if (price == null) continue;
      const books = {}, fair = [];
      for (const b of MARKET_BOOKS) {
        const m = feeds[b]?.[key];
        if (m?.[side] == null) continue;
        books[b] = m[side];
        const p = implied(m[side]);
        fair.push(m[other] != null ? p / (p + implied(m[other])) : p / (1 + oneSidedVig(p)));
      }
      const n = fair.length;
      if (n < 2) continue;
      const next = Object.values(books).sort((a, b) => decimal(b) - decimal(a))[0];
      const p = median(fair), ev = p * decimal(price) - 1;
      if (ev <= 0 || decimal(price) <= decimal(next)) continue;
      rows.push({ id: `${key}|${side}`, league, player: f.player, team: f.team, game: f.game, prop: LEAGUES[league][f.market], line: f.line, side, price, books, n, next,
        fair: +p.toFixed(5), fair_odds: toAm(p), ev: +ev.toFixed(4), beats: +(decimal(price) / decimal(next) - 1).toFixed(4), link: f[side + "Link"] || null });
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
