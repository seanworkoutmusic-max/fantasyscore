// Grades tracked picks from ESPN NFL box scores using PrizePicks NFL fantasy scoring.
import { normName } from "./model.js";

const SB = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard";
const SUM = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary";
const ALIAS = { WSH: "WAS", JAC: "JAX", LA: "LAR" };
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

/** { normName: fantasy points } for one finished game's box score. 2-pt conversions aren't in ESPN's box score. */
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
    const day = etDate(p.start);
    boards[day] ??= fetch(`${SB}?dates=${day}`).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
    const sb = await boards[day];
    const teams = [p.team, p.game?.away, p.game?.home].filter(Boolean).map(canon);
    const ev = (sb.events || []).find((e) => (e.competitions?.[0]?.competitors || []).some((c) => teams.includes(canon(c.team?.abbreviation))));
    if (!ev || !ev.status?.type?.completed) continue;
    boxes[ev.id] ??= fetch(`${SUM}?event=${ev.id}`).then((r) => (r.ok ? r.json() : null)).then(fantasyFromBox).catch(() => null);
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
