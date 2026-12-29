// Arbitrage: both sides of one bet at two places, priced so that either result makes money.
// Every price becomes an "offer": what it costs, fees included, to win $1 if the side lands. Over + Under under $1 is an arb.
// Lines can differ as long as every result is covered: Over 45.5 with Under 47.5 wins at least once, and twice on 46 or 47.
import { normName, implied } from "./model.js";
import { seriesMarkets, teamCode } from "./kalshi.js";
import { kalshiPropUrl } from "./smart.js";
import { polymarketBooks } from "./polymarket.js";
import { novigGet, listOf, loadKey, novigParlayUrl, toAm } from "./novig.js";
import { fanaticsLink } from "./outliers.js";
import { liveGames, liveKey } from "./live.js";
import { players as espnPlayers } from "./espn.js";
import { remember } from "./remember.js";
import { BOOKS } from "./builder.js";
import { logLines } from "./linelog.js";
import { curve, gameCurve, chances, maxGap, MAX_COST } from "./middle.js";

// Taker fee = rate x price x (1 - price) per $1 contract. Polymarket US is the rate for smaller accounts; Novig's is lower before games.
const FEE = { kalshi: () => 0.07, polymarket: () => 0.095, novig: (live) => (live ? 0.06 : 0.03) };
const KEEP = 1.015; // pairs costing up to this are sent, so near misses can be shown
const MAX_PROFIT = 0.5; // past this it's a mislabeled market, not an arb
const MIN_SIZE = 10; // exchange orders paying less than $10 are dust: they look like arbs but can't be bet
const STALE = 60, DAY = 86_400_000;
export const SPORT = {
  nba: { books: { "Player Points": "pts", "Player Rebounds": "reb", "Player Assists": "ast", "Player Threes Made": "threes", "Player Steals": "stl", "Player Blocks": "blk", "Player Blocks + Steals": "sb", "Player Points + Rebounds": "pr", "Player Points + Assists": "pa", "Player Rebounds + Assists": "ra", "Player Points + Rebounds + Assists": "pra" },
    kalshi: { PTS: "pts", REB: "reb", AST: "ast", "3PT": "threes", STL: "stl", BLK: "blk", PR: "pr", PA: "pa", RA: "ra", PRA: "pra" },
    novig: { POINTS: "pts", REBOUNDS: "reb", ASSISTS: "ast", THREE_POINTERS_MADE: "threes", STEALS: "stl", BLOCKS: "blk", POINTS_REBOUNDS: "pr", POINTS_ASSISTS: "pa", REBOUNDS_ASSISTS: "ra", POINTS_REBOUNDS_ASSISTS: "pra" },
    poly: { points: "pts", rebounds: "reb", assists: "ast", threes: "threes", steals: "stl", blocks: "blk", points_rebounds: "pr", points_assists: "pa", rebounds_assists: "ra", points_rebounds_assists: "pra" } },
  nfl: { books: { "Player Touchdowns": "tds", "Player Receiving Yards": "rec_yds", "Player Receptions": "rec", "Player Rushing Yards": "rush_yds", "Player Rushing Attempts": "rush_att", "Player Passing Yards": "pass_yds", "Player Passing Touchdowns": "pass_tds", "Player Passing Completions": "cmp", "Player Passing Attempts": "att", "Player Rushing + Receiving Yards": "rry", "Player Interceptions Thrown": "ints" },
    kalshi: { TD: "tds", RECYDS: "rec_yds", REC: "rec", RSHYDS: "rush_yds", RSHATT: "rush_att", PASSYDS: "pass_yds", PASSTDS: "pass_tds", PASSCOMP: "cmp", PASSATT: "att", PASSINT: "ints" },
    novig: { TOUCHDOWNS: "tds", RECEIVING_YARDS: "rec_yds", RECEPTIONS: "rec", RUSHING_YARDS: "rush_yds", RUSHING_ATTEMPTS: "rush_att", PASSING_YARDS: "pass_yds", PASSING_TOUCHDOWNS: "pass_tds", PASSING_COMPLETIONS: "cmp", PASSING_ATTEMPTS: "att", RUSHING_AND_RECEIVING_YARDS: "rry" },
    poly: { touchdowns: "tds", receiving_yards: "rec_yds", receptions: "rec", rushing_yards: "rush_yds", rushing_attempts: "rush_att", passing_yards: "pass_yds", passing_touchdowns: "pass_tds", passing_completions: "cmp", passing_attempts: "att", scrimmage_yards: "rry", interceptions_thrown: "ints" } },
};
// Quarters and halves, for the odds screen. "x" is the full-game markets the arb finder doesn't use.
const WORDS = { h1: "1st Half", h2: "2nd Half", q1: "1st Quarter", q2: "2nd Quarter", q3: "3rd Quarter", q4: "4th Quarter" }, POLY_PER = { first_half: "h1", second_half: "h2", first_quarter: "q1", second_quarter: "q2", third_quarter: "q3", fourth_quarter: "q4" };
export const PERIODS = ["game", ...Object.keys(WORDS)];
export const EXTRA = { nba: { "Team Total Points": "tt" }, nfl: { "Team Total Points": "tt", "Total Touchdowns": "ttds", "Total Field Goals Made": "tfg" } };
const LINES = ["Moneyline", "Point Spread", "Total Points"];
/** What to ask each place for: { "1st Half Moneyline": "Moneyline" }, Kalshi series and Novig market types. */
export function plan(league, per) {
  const S = SPORT[league], extra = Object.keys(EXTRA[league]);
  if (per === "game") return { books: Object.fromEntries([...Object.keys(S.books), ...LINES].map((m) => [m, m])), kalshi: { GAME: "ml", SPREAD: "spread", TOTAL: "total", ...S.kalshi }, novig: ["MONEY", "SPREAD", "TOTAL", ...Object.keys(S.novig)] };
  if (per === "x") return { books: Object.fromEntries(extra.map((m) => [m, m])), kalshi: { TEAMTOTAL: "tt" }, novig: ["MONEY", "SPREAD", "TEAM_TOTAL"] };
  const w = WORDS[per], c = per[1] + per[0].toUpperCase();
  return { books: { ...Object.fromEntries([...LINES, ...extra, ...Object.keys(S.books)].map((m) => [`${w} ${m}`, m])), ...(league === "nfl" ? { [`${w} Passing Completions`]: "Player Passing Completions" } : {}) },
    kalshi: { [c + "SPREAD"]: "spread", [c + "TOTAL"]: "total", ...(per[0] === "h" ? { [c + "TEAMTOTAL"]: "tt" } : {}) }, novig: per === "h1" ? ["MONEY_1H", "SPREAD_1H", "TOTAL_1H", "TEAM_TOTAL_1H"] : [] };
}
const PARTS = { pr: ["pts", "reb"], pa: ["pts", "ast"], ra: ["reb", "ast"], pra: ["pts", "reb", "ast"], sb: ["stl", "blk"], rry: ["rush_yds", "rec_yds"] };
const NO_BOX = new Set(["ints"]);

// ---- teams: every source spells them its own way
export const NFL = { ARI: "cardinals", ATL: "falcons", BAL: "ravens", BUF: "bills", CAR: "panthers", CHI: "bears", CIN: "bengals", CLE: "browns", DAL: "cowboys", DEN: "broncos", DET: "lions", GB: "packers", HOU: "texans", IND: "colts", JAC: "jaguars", KC: "chiefs",
  LV: "raiders", LAC: "chargers", LAR: "rams", MIA: "dolphins", MIN: "vikings", NE: "patriots", NO: "saints", NYG: "giants", NYJ: "jets", PHI: "eagles", PIT: "steelers", SEA: "seahawks", SF: "49ers", TB: "buccaneers", TEN: "titans", WAS: "commanders" };
const ALIAS = { nfl: { JAX: "JAC", LA: "LAR", WSH: "WAS", ARZ: "ARI", GNB: "GB", KAN: "KC", LVR: "LV", NWE: "NE", NOR: "NO", SFO: "SF", TAM: "TB" }, nba: { GS: "GSW", NY: "NYK", SA: "SAS", NO: "NOP", PHO: "PHX", WSH: "WAS", UTAH: "UTA", BK: "BKN", BRK: "BKN", CHO: "CHA" } };
const NBA = new Set("ATL BOS BKN CHA CHI CLE DAL DEN DET GSW HOU IND LAC LAL MEM MIA MIL MIN NOP NYK OKC ORL PHI PHX POR SAC SAS TOR UTA WAS".split(" "));
/** "JAX" -> "JAC"; null for anything that isn't a team. */
export function canon(league, abbr) { const a = String(abbr || "").toUpperCase(), c = ALIAS[league][a] || a; return (league === "nfl" ? NFL[c] : NBA.has(c)) ? c : null; }
/** "Houston Texans" -> "HOU" */
export const teamOf = (league, name) => (league === "nba" ? teamCode(name) : Object.keys(NFL).find((c) => NFL[c] === String(name || "").trim().split(/\s+/).pop().toLowerCase()) || null);
const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
/** Kalshi's "26DEC24HOUPHI" -> "2026-12-24|HOU|PHI". NFL codes are 2 or 3 letters, so try both splits. */
export function kalshiGame(league, code) {
  const m = /^(\d{2})([A-Z]{3})(\d{2})([A-Z]{4,6})$/.exec(code || ""), mon = m ? MON.indexOf(m[2]) + 1 : 0;
  if (!mon) return null;
  for (const n of [3, 2]) { const a = canon(league, m[4].slice(0, n)), h = canon(league, m[4].slice(n)); if (a && h) return `20${m[1]}-${String(mon).padStart(2, "0")}-${m[3]}|${a}|${h}`; }
  return null;
}
const etDate = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const num = (x) => (x == null || x === "" ? null : Number(x));

// ---- offers: { g: "date|AWAY|HOME", who, name, stat, side: "o"|"u", line, v: venue, odds, cost, avail, link, ml }
// Spreads and moneylines are both "margin", the home team's winning margin: home -6.5 is Over 6.5, away +6.5 is Under 6.5, a moneyline is 0.
const good = (c) => c > 0.005 && c < 0.995;
/** Cost of $1 of payout at an exchange, fee included. */
export const withFee = (venue, p, live) => p + FEE[venue](live) * p * (1 - p);
function exch(o, venue, p, avail, live) { if (p == null || !good(p)) return null; const cost = withFee(venue, p, live); return good(cost) ? { ...o, v: venue, raw: p, cost, odds: toAm(cost), avail: avail ?? null } : null; }

/** One sportsbook feed -> offers. */
export function bookOffers(d, book, league, live, now = Date.now()) {
  const out = [], props = SPORT[league].books;
  for (const e of d.events || []) {
    const start = Date.parse(e.date), a = teamOf(league, e.teams?.away?.name), h = teamOf(league, e.teams?.home?.name);
    if (!a || !h || !start || Boolean(e.live) !== live || (!live && (start <= now || start > now + 8 * DAY))) continue;
    const g = `${etDate(start)}|${a}|${h}`;
    for (const o of e.odds || []) {
      const sel = o.selection || {}, odds = Number(String(o.price ?? "").replace("+", "")), line = num(sel.line);
      if (!(Math.abs(odds) >= 100)) continue;
      let x = null; const ou = { Over: "o", Yes: "o", Under: "u", No: "u" }[sel.side];
      if (props[o.market]) { const name = o.player?.name || sel.name; if (ou && name) x = { who: normName(name), name, stat: props[o.market], side: ou, line: line ?? 0.5 }; }
      else if (EXTRA[league][o.market]) {
        const stat = EXTRA[league][o.market], team = stat === "tt" ? teamOf(league, sel.name || o.team?.name) : null;
        if (ou && line != null && (stat !== "tt" || team === a || team === h)) x = { who: "", stat, side: ou, line, ...(team ? { team } : {}) };
      }
      else if (o.market === "Total Points") { if (ou && line != null) x = { who: "", stat: "total", side: ou, line }; }
      else if (o.market === "Moneyline" || o.market === "Point Spread") {
        const t = teamOf(league, sel.name), ml = o.market === "Moneyline";
        if ((t === a || t === h) && (ml || line != null)) x = { who: "", stat: "margin", side: t === h ? "o" : "u", line: ml ? 0 : t === h ? -line || 0 : line, ml };
      }
      const cost = implied(odds);
      if (x && good(cost)) out.push({ g, ...x, v: book, odds, cost, avail: null, links: o.links, start });
    }
  }
  return out;
}
/** What a Kalshi market's Yes and No are in the shared terms above, without prices. Null if it isn't readable. */
export function kalshiSides(m, stat, league) {
  const parts = String(m.ticker).split("-"), g = kalshiGame(league, parts[1]); if (!g) return null;
  const [, a, h] = g.split("|"), strike = num(m.floor_strike), link = kalshiPropUrl({ id: m.ticker, event: m.event_ticker || parts.slice(0, 2).join("-") });
  if (stat === "ml" || stat === "spread") {
    const t = canon(league, parts[2]?.replace(/\d+$/, "")); if (t !== a && t !== h) return null;
    const L = stat === "ml" ? 0 : strike; if (L == null) return null;
    // "Away wins by over 7.5" is Under -7.5 on the home margin; its No is the home team +7.5.
    const yes = { g, who: "", stat: "margin", ml: stat === "ml", link, side: t === h ? "o" : "u", line: t === h ? L : -L || 0 }; return { yes, no: { ...yes, side: t === h ? "u" : "o" } };
  }
  if (strike == null) return null;
  const x = { g, who: "", stat, side: "o", line: strike, link };
  if (stat === "tt") { x.team = canon(league, parts[2]?.replace(/\d+$/, "")); if (x.team !== a && x.team !== h) return null; }
  else if (stat !== "total") { const name = String(m.yes_sub_title || m.title || "").split(":")[0].trim(); if (!name) return null; x.who = normName(name); x.name = name; }
  return { yes: x, no: { ...x, side: "u" } };
}
/** Kalshi markets for one stat -> offers. Buying Yes takes the Yes ask, buying No the No ask. */
export function kalshiOffers(markets, stat, league, live) {
  const out = [];
  for (const m of markets) {
    const s = kalshiSides(m, stat, league); if (!s) continue;
    const x = exch(s.yes, "kalshi", num(m.yes_ask_dollars), num(m.yes_ask_size_fp), live), y = exch(s.no, "kalshi", num(m.no_ask_dollars), num(m.yes_bid_size_fp), live);
    if (x && !(x.avail < MIN_SIZE)) out.push(x); if (y && !(y.avail < MIN_SIZE)) out.push(y);
  }
  return out;
}
/** Novig markets -> offers. Its book holds bids only: buying Over costs 1 minus the best Under bid. Contracts pay 1 cent. */
export function novigOffers(markets, league, live, now = Date.now()) {
  const out = [], games = {}, side = (m, re) => (m.outcomes || []).find((o) => re.test(o.side || ""));
  for (const m of markets) if (["MONEY", "SPREAD"].includes(m.marketType)) {
    const a = canon(league, String(side(m, /^away/i)?.name || "").split(" ")[0]), h = canon(league, String(side(m, /^home/i)?.name || "").split(" ")[0]);
    if (a && h && m.startsTs) games[m.eventId] = `${etDate(Number(m.startsTs))}|${a}|${h}`;
  }
  for (const m of markets) {
    const g = games[m.eventId], start = Number(m.startsTs); if (!g || (m.status && !/OPEN/i.test(m.status)) || (start <= now) !== live) continue;
    const strike = num(m.strike), team = ["MONEY", "SPREAD"].includes(m.marketType), o = side(m, team ? /^home/i : /^over/i), u = side(m, team ? /^away/i : /^under/i); if (!o || !u) continue;
    let base;
    if (team) base = { g, who: "", stat: "margin", line: m.marketType === "MONEY" ? 0 : -strike || 0, ml: m.marketType === "MONEY" }; // the strike is the home team's line
    else if (m.marketType === "TOTAL") base = { g, who: "", stat: "total", line: strike };
    else if (m.marketType === "TEAM_TOTAL") { const t = teamOf(league, String(m.description || "").replace(/\s+\d[\d.]*\s.*$/, "")); if (!t || !g.split("|").includes(t)) continue; base = { g, who: "", team: t, stat: "tt", line: strike }; }
    else { const stat = SPORT[league].novig[m.marketType], name = m.player?.name || m.playerName || String(m.description || "").replace(new RegExp(`\\s+-?[\\d.]*\\s*${m.marketType}\\s*$`, "i"), "").trim(); if (!stat || !name) continue; base = { g, who: normName(name), name, stat, line: strike }; }
    if (base.line == null) continue;
    for (const [s, me, them] of [["o", o, u], ["u", u, o]]) { const bid = num(them.bid?.price), x = bid ? exch({ ...base, side: s, link: novigParlayUrl([me.outcomeId]) }, "novig", +(1 - bid).toFixed(4), (them.bid.qty || 0) / 100, live) : null; if (x && x.avail >= MIN_SIZE) out.push(x); }
  }
  return out;
}
/** One Polymarket US game -> offers. Prices here can be a little old, so the ones that matter are re-read from the order book. */
export function polyOffers(event, g, league, live) {
  const out = [], [, a, h] = g.split("|"), pre = league === "nba" ? "basketball" : "football", link = `https://polymarket.us/event/${event.slug}`;
  for (const m of event.markets || []) {
    if (m.closed || m.active === false) continue;
    const t = m.sportsMarketType || "", line = num(m.line), long = (m.marketSides || []).find((s) => s.long), base = { g, link, slug: m.slug }; let yes;
    if (t === `${pre}_team_full_game_winner` || t === `${pre}_team_full_game_spread`) {
      const team = teamOf(league, long?.team?.name), ml = t.endsWith("winner"); if ((team !== a && team !== h) || (!ml && line == null)) continue;
      yes = { ...base, who: "", stat: "margin", ml, side: team === h ? "o" : "u", line: ml ? 0 : team === h ? -line || 0 : line };
    } else if (t === "team_total") { const team = teamOf(league, long?.team?.name); if ((team !== a && team !== h) || line == null) continue; yes = { ...base, who: "", team, stat: "tt", side: "o", line }; }
    else if (t === `${pre}_team_full_game_total`) { if (line == null) continue; yes = { ...base, who: "", stat: "total", side: "o", line }; }
    else {
      const stat = t.startsWith(`${pre}_player_`) ? SPORT[league].poly[t.slice(pre.length + 8)] : null, name = m.metadata?.playerName || /^(.+?) \d+\+ /.exec(m.title || "")?.[1];
      if (!stat || !name || !Number.isInteger(line)) continue; // "65+" is Over 64.5
      yes = { ...base, who: normName(name), name, stat, side: "o", line: line - 0.5 };
    }
    const bid = num(m.bestBidQuote?.value), ask = num(m.bestAskQuote?.value), x = exch(yes, "polymarket", ask, null, live), y = bid ? exch({ ...yes, side: yes.side === "o" ? "u" : "o", no: true }, "polymarket", +(1 - bid).toFixed(4), null, live) : null;
    if (x) out.push(x); if (y) out.push(y);
  }
  return out;
}

/** One Polymarket US game -> offers for the game, each quarter and half, and "x". The page is a few MB, so it's read once for all of them. */
export function polyParts(event, g, league, live) {
  const by = { game: [] }, pre = league === "nba" ? "basketball" : "football", put = (k, m) => (by[k] ||= []).push(m);
  for (const m of event.markets || []) {
    const t = m.sportsMarketType || "", tt = new RegExp(`^${pre}_team_total_points(?:_(\\w+))?$`).exec(t), part = new RegExp(`^${pre}_team_((?:first|second|third|fourth)_(?:half|quarter))_(winner|spread|total)$`).exec(t);
    if (tt) { const k = tt[1] ? POLY_PER[tt[1]] : "x"; if (k) put(k, { ...m, sportsMarketType: "team_total" }); }
    // A tie loses both "wins the half" markets, which makes each one the same bet as that team -0.5.
    else if (part) put(POLY_PER[part[1]], part[2] === "winner" ? { ...m, line: -0.5, sportsMarketType: `${pre}_team_full_game_spread` } : { ...m, sportsMarketType: `${pre}_team_full_game_${part[2]}` });
    else by.game.push(m);
  }
  return Object.fromEntries(Object.entries(by).map(([k, markets]) => [k, polyOffers({ ...event, markets }, g, league, live)]));
}

// ---- the search
/** Offers -> groups with at least one covering pair: { id, g, who, name, stat, best, offers: [only the ones in such a pair] }. */
export function findPairs(offers, keep = KEEP, curveOf = null) {
  const groups = new Map(), out = [];
  for (const o of offers) { const k = `${o.g}|${o.who}|${o.stat}`; let x = groups.get(k); if (!x) groups.set(k, (x = { o: [], u: [] })); x[o.side].push(o); }
  for (const [id, x] of groups) {
    if (!x.o.length || !x.u.length) continue;
    const top = new Map(), mids = new Map(); let best = Infinity, value = 0, over; // over: chance of beating any line, worked out only if a middle needs it // the cheapest pair for every two places, so any of them can be switched off on the page
    for (const o of x.o) for (const u of x.u) {
      if (o.line > u.line || o.v === u.v) continue;
      const c = o.cost + u.cost;
      if (c <= 1 / (1 + MAX_PROFIT)) continue;
      const k = `${o.v}|${u.v}`, t = top.get(k), gap = u.line - o.line;
      if (gap > 0 && gap <= maxGap(o.stat) && curveOf && c < MAX_COST) {
        if (over === undefined) over = curveOf([...x.o, ...x.u]) || null;
        const po = over?.(o.line), pu = over?.(u.line), worth = po != null && pu != null ? (1 + po - pu) / c : 0, was = mids.get(k);
        if (worth > 1 && (!was || worth > was.worth)) { mids.set(k, { worth, o, u }); value = Math.max(value, worth); }
      }
      if (c >= keep) continue;
      if (!t || c < t.c - 1e-9 || (c < t.c + 1e-9 && gap > t.gap)) top.set(k, { c, gap, o, u }); // same cost: the wider middle is better
      best = Math.min(best, c);
    }
    if (top.size || mids.size) { const list = [...new Set([...top.values(), ...mids.values()].flatMap((t) => [t.o, t.u]))], f = list[0]; out.push({ id, g: f.g, who: f.who, name: list.find((o) => o.name)?.name || null, stat: f.stat, best, value, over, offers: list }); }
  }
  return out.sort((a, b) => a.best - b.best);
}
/** The chance curve for one bet, from places that price both sides of the same line. */
export function groupCurve(league, live, has = null) {
  return (list) => {
    const two = {}; for (const o of list) (two[`${o.v}|${o.line}`] ||= {})[o.side] = o;
    const { stat, who } = list[0]; if (!who && live) return null; // how much game is left isn't known
    return chances(Object.values(two).filter((t) => t.o && t.u).map((t) => ({ line: t.o.line, p: t.o.cost / (t.o.cost + t.u.cost) })), (p, l) => (who ? curve(stat, p, l, has?.(list[0])) : gameCurve(league, stat, p, l)));
  };
}
/** What the player has so far, or null when it isn't known. */
export const soFar = (stat, stats) => (!stats || NO_BOX.has(stat) ? null : (PARTS[stat] || [stat]).reduce((n, k) => n + (stats[k] || 0), 0));

const POLY_CODE = { nba: { GSW: ["gs", "gsw"], NYK: ["ny", "nyk"], SAS: ["sa", "sas"], NOP: ["no", "nop"], UTA: ["uta", "utah"], WAS: ["was", "wsh"], PHX: ["phx", "pho"], BKN: ["bkn", "bk"], CHA: ["cha", "cho"] }, nfl: { JAC: ["jax", "jac"], LAR: ["lar", "la"], WAS: ["was", "wsh"] } };
async function polyEvent(league, g, fetchImpl) {
  const [date, a, h] = g.split("|"), c = (t) => POLY_CODE[league][t] || [t.toLowerCase()];
  for (const x of c(a)) for (const y of c(h)) {
    const r = await fetchImpl(`https://gateway.polymarket.us/v1/events/slug/${league}-${x}-${y}-${date}`, { signal: AbortSignal.timeout(20_000) });
    if (r.ok) { const e = (await r.json()).event; if (e?.markets) return e; } else if (r.status !== 404 && r.status !== 400) throw new Error("HTTP " + r.status);
  }
  return null;
}
async function pool(items, size, fn) { let i = 0; await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (i < items.length) await fn(items[i++]); })); }

/** Every price at every place for one league: { offers, starts, games, boxOf, done }. offers is null when no game is live. */
export async function gather(league, { live = false, per = "game", fetchImpl = fetch, scores = liveGames, mem = {} } = {}) {
  const t0 = Date.now(), key = (process.env.ODDSBLAZE_API_KEY || "").trim(), want = plan(league, per), full = per === "game", tag = full ? "" : "|" + per, from = {}, lag = {};
  if (!key) throw new Error("ODDSBLAZE_API_KEY is not set in Vercel");
  const box = live ? await scores({ fetchImpl, league }).catch(() => null) : null;
  const done = (x) => ({ league, live, games: box ? Object.keys(box).length : null, rows: [], sources: from, lag, ...x, took: Date.now() - t0, updated_at: new Date().toISOString() });
  if (box && !Object.keys(box).length) return { done, offers: null };
  const get = (k, ttl, fn) => remember(mem, `${league}|${live}|${k}`, ttl, live ? 20_000 : 300_000, fn), why = (e) => (/^HTTP \d+$/.test(e.message) ? e.message : "no response"); // other error text could hold a key
  const offers = [], add = (list) => { for (const o of list) offers.push(o); };

  await pool(BOOKS, live ? 8 : 3, async (b) => {
    try {
      const got = await get(b + tag, live ? 4000 : 45_000, async () => {
        const r = await fetchImpl(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: b, league, market: Object.keys(want.books).join(","), live: String(live) })}`, { signal: AbortSignal.timeout(live ? 4000 : 30_000) });
        if (!r.ok) { if (!full && r.status === 404) return { at: null, list: [] }; throw new Error("HTTP " + r.status); }
        const d = await r.json(); if (!full) for (const e of d.events || []) e.odds = (e.odds || []).filter((o) => want.books[o.market]).map((o) => ({ ...o, market: want.books[o.market] }));
        return { at: Date.parse(d.updated) || null, list: bookOffers(d, b, league, live) };
      });
      if (got.at) lag[b] = Math.max(0, Math.round((Date.now() - got.at) / 1000));
      from[b] = live && lag[b] > STALE ? `${lag[b]}s old` : got.list.length;
      if (typeof from[b] === "number") add(got.list);
    } catch (e) { from[b] = why(e); }
  });
  const starts = {}; for (const o of offers) starts[o.g] ??= o.start;
  const games = Object.keys(starts).sort((a, b) => starts[a] - starts[b]);
  const kser = want.kalshi, kcode = (g) => { const [d, a, h] = g.split("|"); return `${d.slice(2, 4)}${MON[+d.slice(5, 7) - 1]}${d.slice(8)}${a}${h}`; };
  await Promise.all([
    (async () => { // Kalshi: just the live games' markets when there are only a couple, otherwise whole series
      let n = 0, ok = 0; const few = live && games.length <= 2;
      const jobs = Object.entries(kser).flatMap(([s, stat]) => (few ? games.map((g) => [`KX${league.toUpperCase()}${s}`, stat, g]) : [[`KX${league.toUpperCase()}${s}`, stat, null]]));
      await pool(jobs, 6, async ([series, stat, g]) => { try { const l = await get(`k|${series}|${g || ""}`, live ? 5000 : 40_000, async () => kalshiOffers(await seriesMarkets(series, fetchImpl, g ? `${series}-${kcode(g)}` : null), stat, league, live)); ok++; const mine = l.filter((o) => starts[o.g]); n += mine.length; add(mine); } catch { /* counted below */ } });
      from.kalshi = ok ? n : "no response";
    })(),
    (async () => {
      if (!want.novig.length) return;
      try {
        const l = await get("novig" + tag, live ? 6000 : 30_000, async () => {
          const k = loadKey(), raw = []; let after = null, pages = 0;
          do { const d = await novigGet("/v3/catalog/markets", { league: league.toUpperCase(), marketType: want.novig.join(","), limit: 2000, after }, { fetchImpl, key: k }); raw.push(...listOf(d)); after = d?.next || d?.cursor?.next || d?.pagination?.next || null; } while (after && ++pages < 12);
          const list = novigOffers(full || per === "x" ? raw : raw.map((m) => ({ ...m, marketType: String(m.marketType).replace(/_1H$/, "") })), league, live);
          return per === "x" ? list.filter((o) => o.stat === "tt") : list;
        });
        const mine = l.filter((o) => starts[o.g]); from.novig = mine.length; add(mine);
      } catch { from.novig = "no response"; }
    })(),
    (async () => { // each game is a few MB, so only the next dozen, and not too often
      let n = 0, ok = 0;
      await pool(games.slice(0, 12), 3, async (g) => { try { const l = (await get("p|" + g, live ? 10_000 : 180_000, async () => { const e = await polyEvent(league, g, fetchImpl); return e ? polyParts(e, g, league, live) : {}; }))[per] || []; ok++; n += l.length; add(l); } catch { /* counted below */ } });
      from.polymarket = ok || !games.length ? n : "no response";
    })(),
  ]);

  // A bet that's already decided still shows prices for a moment, so drop those lines.
  const boxOf = (g) => { const [d, a, h] = g.split("|"); return box?.[league === "nfl" ? liveKey("nfl", d, NFL[a], NFL[h]) : g] || null; };
  const open = live && full ? offers.filter((o) => { const have = o.who ? soFar(o.stat, boxOf(o.g)?.players?.[o.who]) : null; return have == null || have < o.line; }) : offers;

  if (full) await logLines(league, live, open, starts).catch(() => 0); // builds the odds history
  return { done, offers: open, starts, games, boxOf };
}
/** Swaps listed Polymarket prices for ones just read from the order book, with at least $10 behind them. Unconfirmed ones are dropped. */
export function confirmPoly(offers, exact, live) {
  return offers.flatMap((o) => {
    if (o.v !== "polymarket") return [o];
    const b = exact[o.slug]; if (!b) return []; // never show a Polymarket price that wasn't just confirmed
    let p = 0, qty = 0; // best price with at least $10 behind it
    for (const [px, n] of [...(o.no ? b.over : b.under)].sort((x, y) => y[0] - x[0])) { qty += n; p = px; if (qty >= MIN_SIZE) break; }
    const x = p && qty >= MIN_SIZE ? exch(o, "polymarket", +(1 - p).toFixed(4), qty, live) : null;
    return x ? [x] : [];
  });
}
export const polyRead = (slugs, live, o) => (slugs.length ? polymarketBooks(slugs, { ...o, keep: live ? 12_000 : 90_000, ttl: live ? 4000 : 30_000, wait: live ? 4000 : 7000 }) : {});
export const betLink = (o) => o.link || (o.v === "fanatics" ? fanaticsLink(o.links) : [o.links?.desktop, o.links?.mobile].find((x) => /^https:/.test(x || ""))) || null;
export const espnTeams = (league, gs) => [...new Set(gs.flatMap((g) => g.split("|").slice(1)))].map((t) => (league === "nfl" && t === "JAC" ? "JAX" : t));

export async function findArbs(league, { live = false, fetchImpl = fetch, scores = liveGames, espn = espnPlayers, mem = {} } = {}) {
  const { done, offers: open, starts, games, boxOf } = await gather(league, { live, fetchImpl, scores, mem });
  if (!open) return done({});
  // Re-read Polymarket's order book for anything that looks close, then search again with exact prices and sizes.
  const chance = groupCurve(league, live, (o) => (live ? soFar(o.stat, boxOf(o.g)?.players?.[o.who]) : null));
  const wide = {}; // market -> its cheapest pair, so the likeliest arbs are read first
  for (const r of findPairs(open, live ? 1.04 : 1.02, chance)) for (const p of r.offers) if (p.v === "polymarket") for (const x of r.offers)
    if (x.v !== p.v && x.side !== p.side && (p.side === "o" ? p.line <= x.line : x.line <= p.line)) wide[p.slug] = Math.min(wide[p.slug] ?? 9, p.cost + x.cost);
  const slugs = Object.keys(wide).sort((x, y) => wide[x] - wide[y]).slice(0, live ? 100 : 200), note = {};
  const exact = await polyRead(slugs, live, { fetchImpl, mem, note });
  const read = slugs.filter((x) => exact[x]).length;
  const fixed = confirmPoly(open, exact, live);

  // The closest arbs, plus middles that cost a little but pay off often enough.
  const pairs = findPairs(fixed, KEEP, chance), arbsFirst = pairs.filter((r) => r.best < KEEP).slice(0, 120), found = [...new Set([...arbsFirst, ...pairs.filter((r) => r.value > 1).sort((a, b) => b.value - a.value).slice(0, 80)])], faces = await espn(espnTeams(league, found.filter((r) => r.who).map((r) => r.g)), league).catch(() => ({}));
  const rows = found.map((r) => {
    const [, away, home] = r.g.split("|"), face = r.who ? faces[r.who] : null, b = boxOf(r.g), { players, ...score } = b || {};
    return { id: r.id, league, player: r.who ? face?.name || r.name : null, team: face?.team || null, photo: face?.photo || null, stat: r.stat, has: r.who ? soFar(r.stat, players?.[r.who]) : null,
      game: { away, home, start: new Date(starts[r.g]).toISOString(), live, ...score },
      offers: r.offers.map((o) => ({ s: o.side, l: o.line, v: o.v, o: o.odds, c: +o.cost.toFixed(5), ...(r.over?.(o.line) != null ? { q: +r.over(o.line).toFixed(3) } : {}), ...(o.avail != null ? { a: Math.floor(o.avail) } : {}), ...(o.ml ? { ml: 1 } : {}), k: betLink(o) })) };
  });
  return done({ rows, matched: games.length, found: found.length, polyBooks: `${read}/${slugs.length} of ${Object.keys(wide).length}`, polyVia: note.how });
}

const memo = {};
export const mem = {}; // shared with the odds screen, so opening both doesn't download everything twice
export function arbs(league, live, opts = {}) {
  const id = `${league}|${live}`, hit = memo[id];
  if (hit && Date.now() - hit.t < (live ? 4000 : 30_000)) return hit.v;
  for (const k of Object.keys(mem)) if (Date.now() - mem[k].t > 600_000) delete mem[k];
  const v = findArbs(league, { live, mem, ...opts }), mine = (memo[id] = { t: Date.now(), v });
  v.catch(() => { if (memo[id] === mine) delete memo[id]; });
  return v;
}
