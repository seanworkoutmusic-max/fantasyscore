// Grades tracked picks from ESPN NFL box scores using PrizePicks NFL fantasy scoring.
import { normName } from "./model.js";

const BASE = { nfl: "https://site.api.espn.com/apis/site/v2/sports/football/nfl", nba: "https://site.api.espn.com/apis/site/v2/sports/basketball/nba" };
const ALIAS = { WSH: "WAS", JAC: "JAX", LA: "LAR", GSW: "GS", NYK: "NY", SAS: "SA", NOP: "NO", NOR: "NO", UTA: "UTAH", BRK: "BKN", PHO: "PHX", CHO: "CHA" };
const canon = (t) => ALIAS[(t || "").toUpperCase()] || (t || "").toUpperCase();
const etDate = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/New_York" }).replaceAll("-", "");

const num = (x) => { const n = parseFloat(x); return Number.isFinite(n) ? n : 0; };
const POINTS = {
  passing: { passingYards: 0.04, passingTouchdowns: 4, interceptions: -1 },
  rushing: { rushingYards: 0.1, rushingTouchdowns: 6 },
  receiving: { receptions: 1, receivingYards: 0.1, receivingTouchdowns: 6 },
  fumbles: { fumblesLost: -1 },
  kickReturns: { kickReturnTouchdowns: 6 },
  puntReturns: { puntReturnTouchdowns: 6 },
};

const NBA_POINTS = { points: 1, rebounds: 1.2, assists: 1.5, steals: 3, blocks: 3, turnovers: -1 };

/** NBA: { normName: fantasy points } for players who played (DNP rows have no stats). */
export function nbaFantasyFromBox(summary) {
  const pts = {};
  for (const team of summary?.boxscore?.players || []) {
    for (const cat of team.statistics || []) {
      const keys = cat.keys || [];
      for (const a of cat.athletes || []) {
        const k = normName(a.athlete?.displayName);
        if (!k || a.didNotPlay || !a.stats?.length) continue;
        pts[k] = Math.round(keys.reduce((t, key, i) => t + (NBA_POINTS[key] || 0) * num(a.stats[i]), 0) * 100) / 100;
      }
    }
  }
  return pts;
}

/** NFL: { normName: fantasy points } for one finished game's box score. 2-pt conversions aren't in ESPN's box score. */
export function fantasyFromBox(summary) {
  const pts = {};
  for (const team of summary?.boxscore?.players || []) {
    for (const cat of team.statistics || []) {
      const w = POINTS[cat.name];
      if (!w) continue;
      for (const a of cat.athletes || []) {
        const k = normName(a.athlete?.displayName);
        if (!k) continue;
        pts[k] ??= 0;
        (cat.keys || []).forEach((key, i) => { if (w[key]) pts[k] += w[key] * num(a.stats?.[i]); });
      }
    }
  }
  for (const k of Object.keys(pts)) pts[k] = Math.round(pts[k] * 100) / 100;
  return pts;
}

/** Returns the picks that changed. Picks are graded once their game is final. */
export async function gradePicks(picks) {
  const due = picks.filter((p) => p.status === "pending" && p.start && Date.now() - new Date(p.start) > 3 * 3600_000);
  if (!due.length) return [];
  const boards = {}, boxes = {}, changed = [];
  for (const p of due) {
    const sport = p.sport === "nba" ? "nba" : "nfl";
    const day = etDate(p.start);
    boards[sport + day] ??= fetch(`${BASE[sport]}/scoreboard?dates=${day}`).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    const sb = await boards[sport + day];
    const teams = [p.team, p.game?.away, p.game?.home].filter(Boolean).map(canon);
    const ev = (sb.events || []).find((e) => (e.competitions?.[0]?.competitors || []).some((c) => teams.includes(canon(c.team?.abbreviation))));
    if (!ev || !ev.status?.type?.completed) continue;
    boxes[ev.id] ??= fetch(`${BASE[sport]}/summary?event=${ev.id}`).then((r) => (r.ok ? r.json() : null))
      .then(sport === "nba" ? nbaFantasyFromBox : fantasyFromBox).catch(() => null);
    const pts = await boxes[ev.id];
    if (!pts) continue;
    const actual = pts[normName(p.player)];
    if (actual == null) Object.assign(p, { status: "void", actual: null });
    else {
      const won = p.side === "More" ? actual > p.line : actual < p.line;
      Object.assign(p, { actual, status: actual === p.line ? "push" : won ? "won" : "lost" });
    }
    p.graded_at = new Date().toISOString();
    changed.push(p);
  }
  return changed;
}
