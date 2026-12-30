// Fantasy Rankings: each NFL week's sportsbook team totals and game totals, plus player projections built from sportsbook props.
// A stat no book has posted yet is estimated from the player's other lines or his team's implied total, and marked so.
import { implied, devig, statMean, normName, invNorm, ONE_SIDED_VIG } from "./model.js";
import { NFL, teamOf } from "./arbs.js";
import { players as espnPlayers } from "./espn.js";
import { remember } from "./remember.js";
import { pipe, storeConfigured } from "./store.js";
import { defenses, teamStats } from "./defense.js";

export const BOOKS = ["fanatics", "betmgm", "betrivers", "caesars", "draftkings", "fanduel", "thescore", "hard-rock"];
const STATS = { "Player Passing Yards": ["pass_yds", "yards"], "Player Passing Touchdowns": ["pass_tds", "count"], "Player Interceptions Thrown": ["ints", "poisson"], "Player Rushing Yards": ["rush_yds", "yards"],
  "Player Receiving Yards": ["rec_yds", "yards"], "Player Receptions": ["receptions", "count"], "Player Touchdowns": ["tds", "anytime"], "Player Kicking Points": ["kp", "kicking"], "Player Field Goals Made": ["fg", "count"], "Player Extra Points Made": ["xp", "count"],
  "Player Passing Completions": ["cmp", "count"], "Player Passing Attempts": ["att", "count"], "Player Rushing Attempts": ["car", "count"] };
const SCORE = "Player Fantasy Score", COMBO = "Player Rushing + Receiving Yards", MODEL = Object.fromEntries(Object.values(STATS)), DAY = 86400_000, KICK_SD = 3.4;
const num = (p) => Number(String(p).replace("+", "")), r2 = (x) => Math.round(x * 100) / 100;
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const etDay = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" }); // "2026-12-28"

/** NFL weeks run Tuesday to Monday, and Week 1 starts the day after Labor Day: { season, week, label }. */
export function weekOf(ms) {
  const day = Date.parse(etDay(ms) + "T00:00:00Z"), y = new Date(day).getUTCFullYear(), season = new Date(day).getUTCMonth() < 3 ? y - 1 : y;
  const sep1 = Date.UTC(season, 8, 1), week1 = sep1 + (((8 - new Date(sep1).getUTCDay()) % 7) + 1) * DAY, week = Math.floor((day - week1) / (7 * DAY)) + 1;
  return { season, week, label: week > 18 ? { 19: "Wild Card", 20: "Divisional", 21: "Conference Championships" }[week] || "Super Bowl" : `Week ${week}` };
}
const weekId = (ms) => { const w = weekOf(ms); return `${w.season}w${w.week}`; };

/** The line a book prices closest to a coin flip. ls: { line: { a, b } } with both prices. */
export function mainLine(ls) {
  let best = null;
  for (const [line, s] of Object.entries(ls)) if (s.a != null && s.b != null) { const off = Math.abs(devig(s.a, s.b) - 0.5); if (!best || off < best.off) best = { off, line: Number(line) }; }
  return best && best.off <= 0.12 ? best.line : null; // far from a coin flip means only alternate lines are up
}
/** One book's posting for a stat -> the average it expects. Two-sided lines first; a lone Over only when that's all there is. */
export function bookMean(stat, lines) {
  let best = null;
  for (const [line, s] of Object.entries(lines)) {
    if (s.over == null) continue;
    const two = s.under != null, p = two ? devig(s.over, s.under) : implied(s.over) / ONE_SIDED_VIG, score = (two ? 0 : 1) + Math.abs(p - 0.5);
    if (stat === "tds" ? Number(line) !== 0.5 : false) continue; // 2+ touchdowns isn't the anytime price
    if (!best || score < best.score) best = { score, line: Number(line), p };
  }
  if (!best || (best.score > 1.25 && stat !== "tds")) return null; // only longshot or near-certain Overs: too vague to use
  return MODEL[stat] === "kicking" ? Math.max(0, best.line + invNorm(Math.min(Math.max(best.p, 0.01), 0.99)) * KICK_SD) : statMean(MODEL[stat], stat, best.line, best.p);
}

/** One book's feed -> { games: { "away|home|start": {...} }, props: { gameKey: { player: { name, team, stats } } } }, upcoming games only. */
export function parseFantasy(d, now = Date.now()) {
  const games = {}, props = {};
  for (const e of d?.events || []) {
    const start = Date.parse(e.date), away = teamOf("nfl", e.teams?.away?.name), home = teamOf("nfl", e.teams?.home?.name); if (!(start > now) || !away || !home || e.live) continue;
    const gk = `${weekId(start)}|${away}|${home}`, g = (games[gk] = { away, home, start, spread: {}, total: {}, ta: {}, th: {} }), ps = (props[gk] = {});
    for (const o of e.odds || []) {
      const s = o.selection || {}, line = s.line == null ? null : Number(s.line), price = num(o.price); if (!Number.isFinite(price)) continue;
      if (o.market === "Point Spread" && line != null) { const t = teamOf("nfl", s.name); if (t === home) (g.spread[line] ||= {}).a = price; else if (t === away) (g.spread[-line + 0] ||= {}).b = price; }
      else if (o.market === "Total Points" && line != null) { if (s.side === "Over") (g.total[line] ||= {}).a = price; else if (s.side === "Under") (g.total[line] ||= {}).b = price; }
      else if (o.market === "Team Total Points" && line != null) { const t = teamOf("nfl", s.name || o.team?.name), ls = t === home ? g.th : t === away ? g.ta : null; if (ls && (s.side === "Over" || s.side === "Under")) (ls[line] ||= {})[s.side === "Over" ? "a" : "b"] = price; }
      else if (STATS[o.market]) {
        const name = o.player?.name || s.name, side = s.side === "Over" || s.side === "Yes" ? "over" : s.side === "Under" || s.side === "No" ? "under" : null; if (!name || !side) continue;
        const p = (ps[normName(name)] ||= { name, team: teamOf("nfl", o.player?.team?.name), stats: {} });
        (((p.stats[STATS[o.market][0]] ||= {})[line ?? 0.5] ||= {}))[side] = price;
      }
    }
  }
  return { games, props };
}

/** PrizePicks' feed -> props like a book's, plus each player's Fantasy Score line as `pp`. Picks have no real odds, so its standard line counts as a coin flip;
 *  demons and goblins (harder and easier versions, More only) are skipped. */
export function parsePicks(d, now = Date.now()) {
  const props = {};
  for (const e of d?.events || []) {
    const start = Date.parse(e.date), away = teamOf("nfl", e.teams?.away?.name), home = teamOf("nfl", e.teams?.home?.name); if (!(start > now) || !away || !home || e.live) continue;
    const seen = {}, ps = (props[`${weekId(start)}|${away}|${home}`] = {});
    for (const o of e.odds || []) {
      const s = o.selection || {}, stat = o.market === SCORE ? "pp" : o.market === COMBO ? "rry" : STATS[o.market]?.[0], name = o.player?.name || s.name; if (!stat || stat === "tds" || !name || s.line == null || !["Over", "Under"].includes(s.side)) continue;
      const k = normName(name), p = (seen[k] ||= { name, team: teamOf("nfl", o.player?.team?.name), lines: {} }); ((p.lines[stat] ||= {})[Number(s.line)] ||= {})[s.side] = 1;
    }
    for (const [k, { lines, ...p }] of Object.entries(seen)) {
      const x = { ...p, stats: {} }; let any = false;
      for (const [stat, ls] of Object.entries(lines)) {
        const all = Object.keys(ls).map(Number), both = all.filter((l) => ls[l].Over && ls[l].Under), line = both.length ? both.sort((a, b) => a - b)[both.length >> 1] : all.length === 1 ? all[0] : null;
        if (line == null) continue; any = true; if (stat === "pp") x.pp = line; else if (stat === "rry") x.rry = line; else x.stats[stat] = { [line]: { over: -110, under: -110 } };
      }
      const rush = Number(Object.keys(x.stats.rush_yds || {})[0]); if (x.rry > rush && !x.stats.rec_yds) x.stats.rec_yds = { [x.rry - rush]: { over: -110, under: -110 } }; // his receiving yards are what's left of rushing + receiving
      delete x.rry; if (any) ps[k] = x;
    }
  }
  return { games: {}, props, picks: true };
}

/** The line most books have up, so it's always a real one. A tie goes to the line nearest the middle. */
export function consensus(xs) {
  if (!xs.length) return null;
  const n = {}, mid = median(xs); for (const x of xs) n[x] = (n[x] || 0) + 1;
  return Number(Object.keys(n).sort((a, b) => n[b] - n[a] || Math.abs(a - mid) - Math.abs(b - mid) || a - b)[0]) + 0;
}
/** Books combined -> [{ id, away, home, start, total, spread (home's), implied: { away, home }, est: teams with no posted team total, books }].
 * implied is each team's posted team total. Until one is up, it's worked out from the spread and game total, to the nearest half point. */
export function gameLines(feeds) {
  const by = {};
  for (const f of feeds) for (const [gk, g] of Object.entries(f.games)) {
    const x = (by[gk] ||= { id: gk, away: g.away, home: g.home, start: g.start, v: { total: [], spread: [], ta: [], th: [] } });
    for (const k of Object.keys(x.v)) { const l = mainLine(g[k]); if (l != null) x.v[k].push(l); }
  }
  return Object.values(by).map(({ v, ...g }) => {
    const total = consensus(v.total), spread = consensus(v.spread), both = total != null && spread != null, half = (x) => Math.round(x * 2) / 2;
    const away = consensus(v.ta) ?? (both ? half((total + spread) / 2) : null), home = consensus(v.th) ?? (both ? half((total - spread) / 2) : null);
    return { ...g, total, spread, implied: away != null && home != null ? { away, home } : null, est: [...(v.ta.length ? [] : [g.away]), ...(v.th.length ? [] : [g.home])], books: { away: v.ta.length, home: v.th.length } };
  });
}

const YPC = { RB: 7.3, WR: 12.3, TE: 10.5 }; // typical yards per catch
/** Fills in what the books haven't posted. Returns null until the stat that matters most for the position is up. */
export function complete(pos, stats, teamTotal) {
  const s = { ...stats }, est = [], T = teamTotal ?? 22, fill = (k, v) => { if (s[k] == null) { s[k] = v; est.push(k); } };
  if (pos === "QB") { if (s.pass_yds == null) return null; fill("pass_tds", 0.065 * T); fill("ints", 0.75); fill("rush_yds", 12); fill("tds", 0.12); delete s.receptions; delete s.rec_yds; }
  else if (pos === "K") {
    if (s.kp == null && s.fg != null && s.xp != null) s.kp = 3 * s.fg + s.xp;
    fill("kp", 3.2 + 0.19 * T); // kickers average about 7.5 points when their team is expected to score 22 or 23
    fill("xp", Math.min(0.1 * T, s.kp * 0.45)); fill("fg", Math.max(0, (s.kp - s.xp) / 3));
  } else {
    if (pos === "RB" ? s.rush_yds == null : s.rec_yds == null && s.receptions == null) return null;
    if (pos === "RB" && s.rec_yds == null && s.receptions == null) { fill("receptions", 1.4); fill("rec_yds", 10); }
    fill("rec_yds", s.receptions * YPC[pos]); fill("receptions", s.rec_yds / YPC[pos]);
    fill("tds", (s.rush_yds || 0) / 130 + s.rec_yds / (pos === "RB" ? 220 : 165));
  }
  return { stats: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, r2(v)])), est };
}

/** A typical stat line worth this many PPR points, for a player whose Fantasy Score line is the only one up. */
export function fromScore(pos, pts) {
  if (pos === "QB") return { pass_yds: Math.max(0, (pts - 1.17) / 0.0642), pass_tds: Math.max(0, (pts - 1.17) / 0.0642) / 165 };
  if (pos === "RB") { const c = (0.25 * pts) / 1.929; return { rush_yds: (0.75 * pts) / 0.14615, receptions: c, rec_yds: c * YPC.RB }; }
  return YPC[pos] ? { receptions: pts / (1 + YPC[pos] / 10 + (6 * YPC[pos]) / 165) } : {};
}

/** PrizePicks lines come first: a stat it has posted is used as is, and sportsbooks (averaged) fill in the rest.
 *  rosters: { team: { nameKey: { name, photo, position } } } */
export function projections(feeds, games, rosters) {
  const out = [], G = Object.fromEntries(games.map((g) => [g.id, g])), sums = {}, kicker = {};
  for (const f of feeds) for (const [id, ps] of Object.entries(f.props)) for (const [k, p] of Object.entries(ps)) {
    const [w, a, h] = id.split("|"), gk = G[id] ? id : `${w}|${h}|${a}`; if (!G[gk]) continue; // a source can list a game the books don't have, or swap the home team
    const x = (sums[`${gk}|${k}`] ||= { gk, k, name: p.name, team: p.team, vals: {} }); if (p.pp != null) x.pp = p.pp;
    for (const [stat, lines] of Object.entries(p.stats)) { const m = bookMean(stat, lines); if (m != null) { if (f.picks) (x.own ||= {})[stat] = m; else (x.vals[stat] ||= []).push(m); } }
  }
  const add = (g, team, key, face, name, vals, pos, pp = null) => {
    const mine = team === g.home ? g.implied?.home : g.implied?.away, c = complete(pos, vals, mine) || (pp != null && pos !== "K" ? ((s) => { const x = complete(pos, { ...s, ...vals }, mine); return x && { ...x, est: Object.keys(x.stats).filter((k) => vals[k] == null) }; })(fromScore(pos, pp)) : null); if (!c) return;
    if (pos === "K") kicker[`${g.id}|${team}`] = 1;
    out.push({ id: `${g.id}|${key}`, game: g.id, key, name: face?.name || name, pos, team, opp: team === g.home ? g.away : g.home, home: team === g.home, start: g.start, photo: /\/(\d+)\.png/.exec(face?.photo || "")?.[1] || null, ...(pp != null ? { pp } : {}), ...c });
  };
  for (const { gk, k, name, team: said, vals, pp } of Object.values(sums).map(({ own = {}, vals, ...x }) => ({ ...x, vals: { ...Object.fromEntries(Object.entries(vals).map(([s, v]) => [s, v.reduce((a, b) => a + b, 0) / v.length])), ...own } }))) {
    const g = G[gk], sides = [said, g.away, g.home].filter((t) => t === g.away || t === g.home), team = sides.find((t) => rosters[t]?.[k]) || said, face = rosters[team]?.[k]; if (!team || (team !== g.away && team !== g.home)) continue;
    let pos = face?.position || null; if (pos === "PK") pos = "K"; if (pos === "FB" || pos === "HB") pos = "RB";
    if (!pos) pos = vals.kp || vals.fg ? "K" : vals.pass_yds ? "QB" : null;
    if (["QB", "RB", "WR", "TE", "K"].includes(pos)) add(g, team, k, face, name, vals, pos, pp);
  }
  // A kicker's points follow his team's implied total, so he can be ranked before his own lines are up.
  for (const g of games) if (g.implied) for (const team of [g.away, g.home]) if (!kicker[`${g.id}|${team}`]) { const [k, f] = Object.entries(rosters[team] || {}).find(([, p]) => p.position === "PK" || p.position === "K") || []; if (k) add(g, team, k, f, f.name, {}, "K"); }
  return out;
}

/** Fresh numbers added to what was saved: games that have kicked off stay listed with their last lines. */
export function mergeWeek(saved, games, rows, now = Date.now()) {
  const old = saved || { games: {}, players: {} }, G = {}, P = {};
  for (const g of Object.values(old.games)) if (g.start <= now) G[g.id] = { ...g, started: true };
  for (const g of games) G[g.id] = g;
  for (const p of Object.values(old.players)) if (p.start <= now) P[p.id] = p;
  for (const p of rows) P[p.id] = p;
  return { games: G, players: P };
}

const mem = {};
export async function fantasy({ fetchImpl = fetch, now = Date.now(), rosterOf = (t) => espnPlayers([t]), statsOf = teamStats, store = storeConfigured() ? pipe : null } = {}) {
  const key = (process.env.ODDSBLAZE_API_KEY || "").trim(); if (!key) throw new Error("ODDSBLAZE_API_KEY is not set in Vercel");
  const market = ["Point Spread", "Total Points", "Team Total Points", ...Object.keys(STATS)].join(","), failed = [];
  const picks = remember(mem, "prizepicks", 240_000, 1800_000, async () => { // an extra source: the rankings still work without it
    const r = await fetchImpl(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: "prizepicks", league: "nfl", market: [SCORE, COMBO, ...Object.keys(STATS)].join(","), live: "false" })}`, { signal: AbortSignal.timeout(20_000) }); if (!r.ok) throw new Error("HTTP " + r.status);
    return parsePicks(await r.json(), now);
  }).catch(() => { failed.push("prizepicks"); return null; });
  const feeds = (await Promise.all(BOOKS.map((b) => remember(mem, b, 240_000, 1800_000, async () => {
    const r = await fetchImpl(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: b, league: "nfl", market, live: "false" })}`, { signal: AbortSignal.timeout(20_000) }); if (!r.ok) throw new Error("HTTP " + r.status);
    return parseFantasy(await r.json(), now);
  }).catch(() => { failed.push(b); return null; })))).filter(Boolean);
  if (!feeds.length) throw new Error("No sportsbook odds came back. Try again in a minute.");
  const games = gameLines(feeds).filter((g) => g.start > now), teams = [...new Set(games.flatMap((g) => [g.away, g.home]))];
  const rosters = Object.fromEntries(await Promise.all(teams.map(async (t) => [t, Object.fromEntries(Object.entries(await rosterOf(t).catch(() => ({}))))])));
  const seasonStats = await statsOf({ season: weekOf(now).season }).catch(() => null); if (!seasonStats) failed.push("defense stats");
  const pp = await picks, cur = weekId(now), ids = [...new Set([cur, ...games.map((g) => g.id.split("|")[0])])];
  let rows; try { rows = projections(pp ? [...feeds, pp] : feeds, games, rosters); } catch (e) { if (!pp) throw e; failed.push("prizepicks"); rows = projections(feeds, games, rosters); }
  const old = store ? await store(ids.map((w) => ["GET", `fs:fan:${w}`])).catch(() => null) : null, writes = [];
  const weeks = ids.map((w, i) => {
    let saved = null; try { saved = JSON.parse(old?.[i] || "null"); } catch { /* start over */ }
    const m = mergeWeek(saved, games.filter((g) => g.id.startsWith(w + "|")), rows.filter((p) => p.id.startsWith(w + "|")), now); m.defs = [...(saved?.defs || []).filter((d) => d.start <= now), ...defenses(Object.values(m.games).filter((g) => g.start > now || !saved?.defs?.some((d) => d.game === g.id)), Object.values(m.players), seasonStats)]; const text = JSON.stringify(m);
    if (old && Object.keys(m.games).length && text !== old[i]) writes.push(["SET", `fs:fan:${w}`, text, "EX", String(30 * 86400)]);
    const gs = Object.values(m.games); if (!gs.length) return null;
    return { id: w, ...weekOf(Math.min(...gs.map((g) => g.start))), left: gs.filter((g) => !g.started).length, games: gs.sort((a, b) => a.start - b.start), players: Object.values(m.players), defs: m.defs };
  }).filter(Boolean).sort((a, b) => a.season - b.season || a.week - b.week);
  if (writes.length) await store(writes).catch(() => null);
  // Open on this week until it's nearly over, then on the next one.
  const pick = weeks.find((w) => w.left >= 3) || weeks.find((w) => w.left) || weeks.at(-1);
  return { weeks, show: pick?.id || null, names: NFL, books: feeds.length, picks: pp ? Object.values(pp.props).reduce((n, p) => n + Object.keys(p).length, 0) : 0, ...(failed.length ? { failed } : {}), updated_at: new Date(now).toISOString() };
}
