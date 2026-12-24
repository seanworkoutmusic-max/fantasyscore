// Live NBA scores and box scores from ESPN, cached for 8 seconds.
import { normName } from "./model.js";
import { teamCode } from "./kalshi.js";

const ESPN = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba";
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

let cache = { t: 0, v: null };
/** { "date|AWAY|HOME": { clock, away_score, home_score, players } } for games in progress. */
export function liveGames({ fetchImpl = fetch, now = Date.now } = {}) {
  if (cache.v && Date.now() - cache.t < 8000) return cache.v;
  const get = async (path) => { const r = await fetchImpl(ESPN + path, { signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error(`ESPN: HTTP ${r.status}`); return r.json(); };
  const v = (async () => {
    const days = [...new Set([etDate(now()), etDate(now() - 5 * 3600_000)])], out = {}; // late games run past midnight
    const events = (await Promise.all(days.map((d) => get(`/scoreboard?dates=${d.replaceAll("-", "")}`)))).flatMap((d) => d.events || []);
    await Promise.all(events.filter((e) => e.status?.type?.state === "in").map(async (e) => {
      const side = (h) => e.competitions?.[0]?.competitors?.find((c) => c.homeAway === h) || {}, a = side("away"), h = side("home");
      const players = await get(`/summary?event=${e.id}`).then(parseBox).catch(() => ({}));
      out[`${etDate(e.date)}|${teamCode(a.team?.displayName)}|${teamCode(h.team?.displayName)}`] = { clock: e.status.type.shortDetail || "Live", away_score: Number(a.score) || 0, home_score: Number(h.score) || 0, players };
    }));
    return out;
  })();
  const mine = (cache = { t: Date.now(), v });
  v.catch(() => { if (cache === mine) cache = { t: 0, v: null }; });
  return v;
}
export const resetLive = () => { cache = { t: 0, v: null }; };
