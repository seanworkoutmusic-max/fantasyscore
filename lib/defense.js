// Defense rankings: a D/ST's fantasy points from what sportsbooks expect the other team to score, plus the sacks, takeaways and return TDs
// this defense makes and that offense gives up. Season numbers come from ESPN. Points are Yahoo's default D/ST scoring, like My Matchup.
import { NFL } from "./arbs.js";
import { allowed } from "./matchup.js";
import { pipe, storeConfigured } from "./store.js";

const API = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams", ABBR = { WAS: "wsh", JAC: "jax" }, KEY = "fs:fan:dst", r2 = (x) => Math.round(x * 100) / 100;
export const TEAMS = Object.keys(NFL);
const TYPICAL = { sacks: 2.35, ints: 0.75, fum: 0.45 }; // per team per game, used when ESPN can't be read
const HALF = { sacks: 8, ints: 22, fum: 35 }; // games until a team's own rate counts as much as the league's. Takeaways are mostly luck, sacks much less so
const SD = 9.5; // how far teams usually land from their team total

/** ESPN's team statistics -> { n, d: { sacks, ints, fum } made, o: the same given up }, season totals. */
export function parseTeam(d) {
  const read = (cats) => { const m = {}; for (const c of cats || []) for (const s of c.stats || []) m[`${c.name}.${s.name}`] = Number(s.value) || 0; return m; }, x = read(d?.results?.stats?.categories), n = x["passing.teamGamesPlayed"] || x["defensive.teamGamesPlayed"] || 0;
  if (!n || x["defensive.sacks"] == null) return null; const ints = x["defensiveInterceptions.interceptions"] || 0;
  return { n, d: { sacks: x["defensive.sacks"], ints, fum: Math.max(0, (x["miscellaneous.totalTakeaways"] || 0) - ints) }, o: { sacks: x["passing.sacks"] || 0, ints: x["passing.interceptions"] || 0, fum: x["miscellaneous.fumblesLost"] || 0 } };
}
const per = (t, side, k) => t[side][k] / t.n;
export function league(teams) {
  const xs = Object.values(teams || {}); if (xs.length < 16) return { ...TYPICAL };
  return Object.fromEntries(Object.keys(TYPICAL).map((k) => [k, xs.reduce((s, t) => s + per(t, "d", k), 0) / xs.length]));
}
/** Average points for points allowed, when the other team is expected to score `mean`. */
export function allowedPoints(mean) {
  let s = 0, w = 0; for (let x = Math.floor(mean - 4 * SD); x <= mean + 4 * SD; x++) { const p = Math.exp(-((x - mean) ** 2) / (2 * SD * SD)); s += p * allowed(Math.max(0, x)); w += p; } return s / w;
}
/** One defense against one offense. ints: what books expect the other quarterback to throw, when that's posted. */
export function project(def, off, lg, against, ints = null) {
  const tilt = (t, side, k) => (t ? 1 + (per(t, side, k) / lg[k] - 1) * (t.n / (t.n + HALF[k])) : 1), exp = (k) => lg[k] * tilt(def, "d", k) * tilt(off, "o", k);
  const s = { sacks: exp("sacks"), ints: ints ?? exp("ints"), fum: exp("fum") }; s.tds = 0.1 * (s.ints + s.fum) + 0.04; // about one takeaway in ten is run back, plus kick returns
  return { pts: r2(s.sacks + 2 * (s.ints + s.fum) + 6 * s.tds + 0.12 + allowedPoints(against)), stats: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, r2(v)])) };
}
/** Every defense in these games. Matchup tags compare season rates: `own` ranks what this defense makes, `soft` how much that offense gives up (1 is the most). */
export function defenses(games, players, teams) {
  const lg = league(teams), worth = (t, side) => (per(t, side, "sacks") + 2 * (per(t, side, "ints") + per(t, side, "fum"))), order = (side) => { const xs = Object.keys(teams || {}).sort((a, b) => worth(teams[b], side) - worth(teams[a], side)); return (t) => xs.indexOf(t) + 1 || null; }, own = order("d"), soft = order("o"), out = [];
  for (const g of games) if (g.implied) for (const team of [g.away, g.home]) {
    const home = team === g.home, opp = home ? g.away : g.home, against = home ? g.implied.away : g.implied.home; if (against == null) continue;
    const qb = players.filter((p) => p.game === g.id && p.team === opp && p.pos === "QB" && p.stats.ints != null && !p.est.includes("ints")).sort((a, b) => (b.stats.pass_yds || 0) - (a.stats.pass_yds || 0))[0];
    const x = project(teams?.[team], teams?.[opp], lg, against, qb?.stats.ints ?? null), t = teams?.[team], o = teams?.[opp], season = (z, side) => (z ? Object.fromEntries(Object.keys(TYPICAL).map((k) => [k, r2(per(z, side, k))])) : null);
    out.push({ id: `${g.id}|${team}|def`, game: g.id, team, opp, home, start: g.start, against, ...x, posted: Boolean(qb), own: own(team), soft: soft(opp), made: season(t, "d"), gave: season(o, "o") });
  }
  return out;
}

let kept = null;
/** Season numbers for all 32 teams, read from ESPN twice a day. */
export async function teamStats({ season, fetchImpl = fetch, now = Date.now(), store = storeConfigured() ? pipe : null } = {}) {
  if (kept?.season === season && now - kept.t < 12 * 3600_000) return kept.teams;
  if (store) try { const x = JSON.parse((await store([["GET", KEY]]))[0]); if (x?.season === season && now - x.t < 12 * 3600_000) { kept = x; return x.teams; } } catch { /* read it again */ }
  const teams = {}, todo = [...TEAMS];
  await Promise.all(Array.from({ length: 8 }, async () => { for (let t; (t = todo.shift()); ) try { const r = await fetchImpl(`${API}/${(ABBR[t] || t).toLowerCase()}/statistics?season=${season}`, { signal: AbortSignal.timeout(8000) }), x = r.ok ? parseTeam(await r.json()) : null; if (x) teams[t] = x; } catch { /* the league average stands in */ } }));
  if (Object.keys(teams).length >= 28) { kept = { season, t: now, teams }; if (store) await store([["SET", KEY, JSON.stringify(kept), "EX", String(7 * 86400)]]).catch(() => null); }
  return Object.keys(teams).length ? teams : kept?.teams || null;
}
