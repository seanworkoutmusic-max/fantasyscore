import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTeam, league, allowedPoints, project, defenses, teamStats, TEAMS } from "../lib/defense.js";
import { fantasy } from "../lib/fantasy.js";
import { addReading, emptyLog } from "../lib/weeklog.js";

const espn = (n, ds, di, take, os, oi, ofl) => ({ results: { stats: { categories: [{ name: "passing", stats: [{ name: "sacks", value: os }, { name: "interceptions", value: oi }, { name: "teamGamesPlayed", value: n }] }, { name: "miscellaneous", stats: [{ name: "totalTakeaways", value: take }, { name: "fumblesLost", value: ofl }] }, { name: "defensive", stats: [{ name: "sacks", value: ds }] }, { name: "defensiveInterceptions", stats: [{ name: "interceptions", value: di }] }] }, opponent: [{ name: "passing", stats: [{ name: "sacks", value: 999 }] }] } });
const MIN = espn(15, 52, 15, 23, 41, 14, 6), MIA = espn(15, 25, 10, 13, 48, 11, 5), AVG = espn(15, 35, 11, 18, 35, 11, 7);
const teams = () => ({ ...Object.fromEntries(TEAMS.map((t) => [t, parseTeam(AVG)])), MIN: parseTeam(MIN), MIA: parseTeam(MIA) });
const game = (away, home, a, h) => ({ id: `2026w17|${away}|${home}`, away, home, start: 2e12, implied: { away: a, home: h } });

test("ESPN's numbers are read for the team, not its opponents", () => {
  assert.deepEqual(parseTeam(MIN), { n: 15, d: { sacks: 52, ints: 15, fum: 8 }, o: { sacks: 41, ints: 14, fum: 6 } }); assert.equal(parseTeam({}), null);
});
test("fewer points expected is always better, and pass rush and turnovers move it", () => {
  for (let x = 8; x < 38; x++) assert.ok(allowedPoints(x) > allowedPoints(x + 1));
  const T = teams(), lg = league(T), avg = project(T.BUF, T.DAL, lg, 22.5).pts; assert.ok(avg > 5.5 && avg < 8.5, String(avg));
  const good = project(T.MIN, T.MIA, lg, 14.5), bad = project(T.MIA, T.MIN, lg, 14.5); assert.ok(good.pts > bad.pts + 1); assert.ok(good.stats.sacks > 3.2 && good.stats.sacks < 5);
  assert.equal(project(T.MIN, T.MIA, lg, 14.5, 1.1).stats.ints, 1.1); assert.ok(project(null, null, league(null), 20).pts > 5);
});
test("a great defense against a weak offense ranks first", () => {
  const qb = { game: "2026w17|MIN|MIA", team: "MIA", pos: "QB", stats: { ints: 1.05 }, est: [] }, d = defenses([game("MIN", "MIA", 24.5, 14.5), game("BUF", "DAL", 24, 20)], [qb], teams()).sort((a, b) => b.pts - a.pts);
  assert.deepEqual([d.length, d[0].team, d[0].opp, d[0].against, d[0].posted, d[0].own, d[0].home], [4, "MIN", "MIA", 14.5, true, 1, false]); assert.ok(d[0].soft <= 3); assert.equal(d.find((x) => x.team === "MIA").posted, false);
});
test("season numbers are read once, then kept, and a broken ESPN doesn't break the rankings", async () => {
  let n = 0; const db = {}, store = async (c) => c.map(([op, k, v]) => (op === "GET" ? db[k] ?? null : ((db[k] = v), "OK"))), ok = async () => (n++, { ok: true, json: async () => AVG });
  assert.equal(await teamStats({ season: 1999, fetchImpl: async () => { throw new Error("down"); }, store }), null);
  assert.equal(Object.keys(await teamStats({ season: 2026, fetchImpl: ok, store })).length, 32); await teamStats({ season: 2026, fetchImpl: ok, store }); assert.equal(n, 32); assert.ok(db["fs:fan:dst"]);
});
test("the week carries its defenses, keeps started ones, and the win chance log uses them", async () => {
  process.env.ODDSBLAZE_API_KEY ||= "x"; const now = Date.parse("2026-12-30T12:00:00Z"), db = {}, store = async (c) => c.map(([op, k, v]) => (op === "GET" ? db[k] ?? null : ((db[k] = v), "OK")));
  const P = (market, selection, price) => ({ market, selection, price }), feed = { events: [{ date: "2027-01-03T18:00:00Z", teams: { away: { name: "Minnesota Vikings" }, home: { name: "Miami Dolphins" } }, odds: [["Point Spread", { name: "Miami Dolphins", line: 10 }], ["Point Spread", { name: "Minnesota Vikings", line: -10 }], ["Total Points", { side: "Over", line: 39 }], ["Total Points", { side: "Under", line: 39 }]].map(([m, s]) => P(m, s, "-110")) }] };
  const run = (t) => fantasy({ now: t, store, rosterOf: async () => ({}), statsOf: async () => teams(), fetchImpl: async () => ({ ok: true, json: async () => feed }) });
  const w = (await run(now)).weeks[0], min = w.defs.find((d) => d.team === "MIN"); assert.deepEqual([w.defs.length, min.against], [2, 14.5]);
  const later = (await run(Date.parse("2027-01-03T19:00:00Z"))).weeks.find((x) => x.id === w.id); assert.deepEqual(later.defs.find((d) => d.team === "MIN"), min);
  const log = emptyLog(); addReading(log, now, { week: w }); assert.deepEqual(log.p["MIN|def"], [[0, min.pts, 0]]);
});
