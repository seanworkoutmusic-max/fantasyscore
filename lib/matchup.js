// Matchup tracker: live fantasy points for every NFL player in a week, from ESPN's box scores, with Yahoo's default scoring.
// Catches are kept apart (r) so the page can score them as PPR, half or standard. Nothing about anyone's team comes here.
import { normName } from "./model.js";
import { canon, NFL } from "./arbs.js";
import { players as espnPlayers } from "./espn.js";
import { pipe, storeConfigured } from "./store.js";

const API = "https://site.api.espn.com/apis/site/v2/sports/football/nfl";
const KEYS = { passing: { passingYards: "py", passingTouchdowns: "ptd", interceptions: "int" }, rushing: { rushingYards: "ry", rushingTouchdowns: "rtd" }, receiving: { receptions: "r", receivingYards: "cy", receivingTouchdowns: "ctd" },
  fumbles: { fumblesLost: "fl" }, kickReturns: { kickReturnTouchdowns: "rt" }, puntReturns: { puntReturnTouchdowns: "rt" }, kicking: { "fieldGoalsMade/fieldGoalAttempts": "fgm", "extraPointsMade/extraPointAttempts": "xp" } };
const WORTH = { py: 0.04, ptd: 4, int: -1, ry: 0.1, rtd: 6, cy: 0.1, ctd: 6, fl: -2, rt: 6, two: 2, fg: 3, fg40: 4, fg50: 5, xp: 1 };
const TEXT = { py: "pass yds", ptd: "pass TD", int: "INT", ry: "rush yds", rtd: "rush TD", r: "rec", cy: "rec yds", ctd: "rec TD", rt: "return TD", two: "2-pt", fl: "fumble lost", fg: "FG", fg40: "FG 40+", fg50: "FG 50+", xp: "XP" };
const r2 = (x) => Math.round(x * 100) / 100;
/** Yahoo's points for a defense by points allowed. */
export const allowed = (pa) => (pa <= 0 ? 10 : pa < 7 ? 7 : pa < 14 ? 4 : pa < 21 ? 1 : pa < 28 ? 0 : pa < 35 ? -1 : -4);

/** Share of a game still to play. */
export function leftOf(state, period = 0, clock = 0) {
  if (state === "pre") return 1; if (state !== "in") return 0;
  return period > 4 ? 0.04 : Math.min(1, Math.max(0, ((4 - period) * 900 + (Number(clock) || 0)) / 3600));
}
/** One ESPN game summary -> { "KC|patrick mahomes": { p: points without catches, r: catches, t: "196 pass yds, ..." }, "KC|def": {...} } */
export function scoreGame(d) {
  const raw = {}, out = {}, teams = {}, of = (t) => canon("nfl", t?.abbreviation), scoring = d.scoringPlays || [];
  for (const t of d.header?.competitions?.[0]?.competitors || []) { const c = of(t.team); if (c) teams[c] = { score: Number(t.score) || 0 }; }
  for (const t of d.boxscore?.teams || []) { const c = of(t.team), n = (k) => Number(String(t.statistics?.find((s) => s.name === k)?.displayValue ?? 0).split("-")[0]) || 0; if (c) teams[c] = { score: 0, ...teams[c], sacked: n("sacksYardsLost"), picked: n("interceptions"), lost: n("fumblesLost") }; }
  for (const t of d.boxscore?.players || []) { const c = of(t.team); if (!c) continue;
    for (const g of t.statistics || []) { const want = KEYS[g.name]; if (!want) continue;
      for (const a of g.athletes || []) { const p = (raw[`${c}|${normName(a.athlete?.displayName)}`] ||= {}); (g.keys || []).forEach((k, i) => { if (want[k]) p[want[k]] = (p[want[k]] || 0) + (parseInt(a.stats?.[i], 10) || 0); }); } } }
  const def = Object.fromEntries(Object.keys(teams).map((c) => [c, { td: 0, saf: 0, blk: 0, gave: 0 }]));
  for (const s of scoring) {
    const c = of(s.team), text = s.text || "", type = s.type?.text || "", fg = /^(.+?) (\d+) Yd Field Goal/i.exec(text); if (!def[c]) continue;
    if (fg) { const p = raw[`${c}|${normName(fg[1])}`]; if (p) { const y = Number(fg[2]), k = y >= 50 ? "fg50" : y >= 40 ? "fg40" : "fg"; p[k] = (p[k] || 0) + 1; p.seen = (p.seen || 0) + 1; } }
    if (/two-point conversion/i.test(text)) { const m = /\(([^()]+?) (?:Pass to ([^()]+?)|Run|Rush)(?: for)? Two-Point Conversion/i.exec(text); for (const n of [m?.[1], m?.[2]]) { const p = n && raw[`${c}|${normName(n)}`]; if (p) p.two = (p.two || 0) + 1; } }
    if (/safety/i.test(type)) { def[c].saf++; def[c].gave += 2; }
    const back = /(interception|fumble).*(return|recovery).*touchdown|(interception|fumble return) touchdown/i.test(type); // points an offense gave up don't count against its own defense
    if (back || /(punt|kickoff|kick|field goal).*touchdown/i.test(type)) { def[c].td++; if (back) def[c].gave += 6; }
  }
  for (const dr of [...(d.drives?.previous || []), ...(d.drives?.current ? [d.drives.current] : [])]) { const c = of(dr.team), other = Object.keys(teams).find((t) => t !== c); if (!def[other]) continue;
    for (const p of dr.plays || []) if (/^blocked/i.test(p.type?.text || "") || /\bBLOCKED\b/.test(p.text || "")) def[other].blk++; }
  for (const [k, s] of Object.entries(raw)) {
    if (s.fgm > (s.seen || 0)) s.fg = (s.fg || 0) + s.fgm - (s.seen || 0); // made kicks whose distance isn't listed yet
    const used = Object.keys(TEXT).filter((x) => s[x]); if (!used.length && !["py", "ry", "r", "fgm", "xp"].some((x) => x in s)) continue;
    out[k] = { p: r2(used.reduce((n, x) => n + s[x] * (WORTH[x] || 0), 0)), r: s.r || 0, t: used.map((x) => `${s[x]} ${TEXT[x]}`).join(", ") };
  }
  for (const c of Object.keys(teams)) {
    const o = teams[Object.keys(teams).find((t) => t !== c)], x = def[c]; if (!o) continue;
    const pa = Math.max(0, o.score - def[Object.keys(teams).find((t) => t !== c)].gave), sk = o.sacked || 0, i = o.picked || 0, f = o.lost || 0;
    out[`${c}|def`] = { p: sk + 2 * (i + f + x.saf + x.blk) + 6 * x.td + allowed(pa), r: 0, t: [[sk, "sack"], [i, "INT"], [f, "fumble rec"], [x.td, "TD"], [x.saf, "safety"], [x.blk, "blocked kick"]].filter(([n]) => n).map(([n, w]) => `${n} ${w}`).concat(`${pa} allowed`).join(", ") };
  }
  return out;
}

const mem = {}, TTL = { in: 12_000, post: 6 * 3600_000 };
/** { games: { KC: { opp, home, state, left, clock, score, oppScore, start } }, players } for one week. */
export async function weekPoints(season, week, { fetchImpl = fetch, now = Date.now, store = storeConfigured() ? pipe : null } = {}) {
  const get = async (u) => { const r = await fetchImpl(API + u, { signal: AbortSignal.timeout(12_000) }); if (!r.ok) throw new Error(`ESPN: HTTP ${r.status}`); return r.json(); };
  const type = week > 18 ? 3 : 2, d = await get(`/scoreboard?seasontype=${type}&week=${week > 18 ? week - 18 : week}&dates=${season}`), games = {}, players = {}, need = [];
  for (const e of d.events || []) {
    const c = e.competitions?.[0]?.competitors || [], h = c.find((x) => x.homeAway === "home"), a = c.find((x) => x.homeAway === "away"), H = canon("nfl", h?.team?.abbreviation), A = canon("nfl", a?.team?.abbreviation), st = e.status || {}, state = st.type?.state || "pre"; if (!H || !A) continue;
    const base = { state, left: r2(leftOf(state, st.period, st.clock)), clock: state === "pre" ? "" : st.type?.shortDetail || "", start: e.date };
    games[H] = { ...base, opp: A, home: true, score: Number(h.score) || 0, oppScore: Number(a.score) || 0 }; games[A] = { ...base, opp: H, home: false, score: Number(a.score) || 0, oppScore: Number(h.score) || 0 };
    if (state !== "pre") need.push({ id: e.id, state });
  }
  const has = (g) => { const m = mem[g.id]; return m && m.state === g.state && now() - m.t < TTL[g.state]; }, cold = need.filter((g) => g.state === "post" && !has(g));
  if (store && cold.length) { const got = await store(cold.map((g) => ["GET", `fs:box:${g.id}`])).catch(() => []); cold.forEach((g, i) => { try { const v = JSON.parse(got[i] || "null"); if (v) mem[g.id] = { t: now(), state: "post", v }; } catch { /* read it again */ } }); }
  const todo = need.filter((g) => !has(g)), saves = []; let i = 0, failed = 0;
  await Promise.all(Array.from({ length: Math.min(6, todo.length) }, async () => { while (i < todo.length) { const g = todo[i++]; try { const v = scoreGame(await get(`/summary?event=${g.id}`)); mem[g.id] = { t: now(), state: g.state, v }; if (g.state === "post") saves.push(["SET", `fs:box:${g.id}`, JSON.stringify(v), "EX", "43200"]); } catch { failed++; } } }));
  if (store && saves.length) await store(saves).catch(() => null);
  for (const g of need) Object.assign(players, mem[g.id]?.v || {});
  return { season, week, games, players, live: need.some((g) => g.state === "in"), ...(failed ? { failed } : {}), updated_at: new Date(now()).toISOString() };
}
/** Everyone who can be in a lineup: [team, name, position, ESPN photo id, key]. */
export async function playerPool({ rosterOf = (t) => espnPlayers([t]) } = {}) {
  const POS = { QB: "QB", RB: "RB", FB: "RB", HB: "RB", WR: "WR", TE: "TE", PK: "K", K: "K" }, out = [];
  await Promise.all(Object.keys(NFL).map(async (t) => { for (const [key, p] of Object.entries(await rosterOf(t).catch(() => ({})))) if (POS[p.position]) out.push([t, p.name, POS[p.position], /\/(\d+)\.png/.exec(p.photo || "")?.[1] || "", key]); }));
  if (out.length < 200) throw new Error("NFL rosters didn't load. Try again in a minute.");
  return { players: out.sort((a, b) => (a[1] < b[1] ? -1 : 1)), names: NFL };
}
