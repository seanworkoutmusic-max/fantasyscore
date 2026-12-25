// Live NBA and NFL scores and box scores from ESPN, cached for 8 seconds.
import { normName } from "./model.js";
import { teamCode } from "./kalshi.js";

const ESPN = { nba: "https://site.api.espn.com/apis/site/v2/sports/basketball/nba", nfl: "https://site.api.espn.com/apis/site/v2/sports/football/nfl" };
const etDate = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const COLS = { PTS: "pts", REB: "reb", AST: "ast", STL: "stl", BLK: "blk", "3PT": "threes", MIN: "min" };

/** ESPN summary -> { player key: { pts, reb, ast, stl, blk, threes, min } } */
export function parseBox(d) {
  const out = {};
  for (const team of d?.boxscore?.players || []) for (const s of team.statistics || []) {
    const names = s.names || s.labels || [];
    for (const a of s.athletes || []) {
      const row = {};
      names.forEach((n, i) => { const v = parseInt(a.stats?.[i], 10); if (COLS[n] && Number.isFinite(v)) row[COLS[n]] = v; }); // "3-7" threes -> 3 made
      if (Object.keys(row).length) out[normName(a.athlete?.displayName)] = row;
    }
  }
  return out;
}

const NFL_COLS = { passing: { "completions/passingAttempts": ["cmp", "att"], passingYards: ["pass_yds"], passingTouchdowns: ["pass_tds"] }, rushing: { rushingAttempts: ["rush_att"], rushingYards: ["rush_yds"], rushingTouchdowns: ["td_rush"] },
  receiving: { receptions: ["rec"], receivingYards: ["rec_yds"], receivingTouchdowns: ["td_rec"] }, kickReturns: { kickReturnTouchdowns: ["td_kr"] }, puntReturns: { puntReturnTouchdowns: ["td_pr"] },
  defensive: { defensiveTouchdowns: ["td_def"] }, interceptions: { interceptionTouchdowns: ["td_int"] } };
/** ESPN NFL summary -> { player key: { rec, rec_yds, rush_yds, pass_yds, tds, ... } }. tds is touchdowns scored, not thrown. */
export function parseNflBox(d) {
  const out = {};
  for (const team of d?.boxscore?.players || []) for (const g of team.statistics || []) {
    const cols = NFL_COLS[g.name]; if (!cols) continue;
    for (const a of g.athletes || []) {
      const row = (out[normName(a.athlete?.displayName)] ||= {});
      (g.keys || []).forEach((k, i) => cols[k]?.forEach((name, j) => { const v = parseInt(String(a.stats?.[i] ?? "").split("/")[j], 10); if (Number.isFinite(v)) row[name] = v; }));
    }
  }
  for (const r of Object.values(out)) r.tds = (r.td_rush || 0) + (r.td_rec || 0) + (r.td_kr || 0) + (r.td_pr || 0) + Math.max(r.td_def || 0, r.td_int || 0); // a pick-six can be listed twice
  return out;
}
const nick = (name) => String(name || "").trim().split(/\s+/).pop().toLowerCase(); // "Houston Texans" -> "texans"
/** How liveGames names a game. NFL nicknames are unique and a team plays once a week, so no date is needed. */
export const liveKey = (league, date, away, home) => (league === "nfl" ? `${nick(away)}|${nick(home)}` : `${date}|${teamCode(away)}|${teamCode(home)}`);

const caches = {};
/** { liveKey: { clock, away_score, home_score, players } } for games in progress. */
export function liveGames({ fetchImpl = fetch, now = Date.now, league = "nba" } = {}) {
  if (caches[league] && Date.now() - caches[league].t < 8000) return caches[league].v;
  const get = async (path) => { const r = await fetchImpl(ESPN[league] + path, { signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error(`ESPN: HTTP ${r.status}`); return r.json(); };
  const v = (async () => {
    const days = [...new Set([etDate(now()), etDate(now() - 5 * 3600_000)])], out = {}; // late games run past midnight
    const events = (await Promise.all(days.map((d) => get(`/scoreboard?dates=${d.replaceAll("-", "")}`)))).flatMap((d) => d.events || []);
    await Promise.all(events.filter((e) => e.status?.type?.state === "in").map(async (e) => {
      const side = (h) => e.competitions?.[0]?.competitors?.find((c) => c.homeAway === h) || {}, a = side("away"), h = side("home");
      const players = await get(`/summary?event=${e.id}`).then(league === "nfl" ? parseNflBox : parseBox).catch(() => ({}));
      out[liveKey(league, etDate(e.date), a.team?.displayName, h.team?.displayName)] = { clock: e.status.type.shortDetail || "Live", away_score: Number(a.score) || 0, home_score: Number(h.score) || 0, players };
    }));
    return out;
  })();
  const mine = (caches[league] = { t: Date.now(), v });
  v.catch(() => { if (caches[league] === mine) delete caches[league]; });
  return v;
}
export const resetLive = () => { for (const k of Object.keys(caches)) delete caches[k]; };
