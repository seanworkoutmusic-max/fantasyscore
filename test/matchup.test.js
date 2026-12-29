import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { scoreGame, allowed, leftOf, weekPoints } from "../lib/matchup.js";

const G = { passing: ["completions/passingAttempts", "passingYards", "yardsPerPassAttempt", "passingTouchdowns", "interceptions"], rushing: ["rushingAttempts", "rushingYards", "yardsPerRushAttempt", "rushingTouchdowns", "longRushing"], receiving: ["receptions", "receivingYards", "yardsPerReception", "receivingTouchdowns", "longReception"],
  fumbles: ["fumbles", "fumblesLost", "fumblesRecovered"], kicking: ["fieldGoalsMade/fieldGoalAttempts", "fieldGoalPct", "longFieldGoalMade", "extraPointsMade/extraPointAttempts", "totalKickingPoints"] };
const side = (t, rows) => ({ team: { abbreviation: t }, statistics: Object.keys(G).map((name) => ({ name, keys: G[name], athletes: rows.filter((r) => r[0] === name).map(([, n, ...stats]) => ({ athlete: { displayName: n }, stats })) })) });
const team = (t, sack, int, fl) => ({ team: { abbreviation: t }, statistics: [{ name: "sacksYardsLost", displayValue: `${sack}-20` }, { name: "interceptions", displayValue: String(int) }, { name: "fumblesLost", displayValue: String(fl) }] });
const total = (x, ppr = 1) => Math.round((x.p + ppr * x.r) * 100) / 100;
// Real lines from a Yahoo matchup, with the points Yahoo gave them.
const D = { header: { competitions: [{ competitors: [{ team: { abbreviation: "WSH" }, score: "17" }, { team: { abbreviation: "MIN" }, score: "10" }] }] }, boxscore: { teams: [team("WSH", 4, 0, 0), team("MIN", 2, 1, 1)], players: [
  side("MIN", [["passing", "Patrick Mahomes", "20/30", "196", "6", "2", "1"], ["passing", "Kirk Cousins", "27/36", "231", "6.4", "0", "1"], ["rushing", "Kirk Cousins", "2", "1", "1", "1", "1"], ["rushing", "Derrick Henry", "12", "24", "2", "0", "9"], ["fumbles", "Derrick Henry", "1", "1", "0"], ["rushing", "Sean Tucker", "20", "125", "6", "1", "30"], ["receiving", "Sean Tucker", "3", "4", "1", "0", "3"], ["receiving", "Khalil Shakir", "7", "103", "15", "1", "40"], ["kicking", "Evan McPherson", "2/2", "100", "52", "5/5", "11"], ["kicking", "Matt Gay", "3/3", "100", "45", "1/1", "10"]]), side("WSH", [])] },
  scoringPlays: [["Evan McPherson 33 Yd Field Goal"], ["Evan McPherson 52 Yd Field Goal"], ["Matt Gay 25 Yd Field Goal"], ["Matt Gay 45 Yd Field Goal"]].map(([text]) => ({ type: { text: "Field Goal Good" }, text, team: { abbreviation: "MIN" } })),
  drives: { previous: [{ team: { abbreviation: "WSH" }, plays: [{ type: { text: "Blocked Field Goal" }, text: "47 yard field goal is BLOCKED" }] }] } };

test("points match what Yahoo gave the same stat lines", () => {
  const s = scoreGame(D), p = (n) => total(s["MIN|" + n]);
  assert.deepEqual(["patrick mahomes", "kirk cousins", "derrick henry", "sean tucker", "khalil shakir", "evan mcpherson", "matt gay"].map(p), [14.84, 14.34, 0.4, 21.9, 23.3, 13, 11]);
  assert.equal(s["MIN|def"].p, 7); // 4 sacks, a blocked kick, 17 allowed
  assert.equal(total(s["MIN|khalil shakir"], 0.5), 19.8); assert.match(s["MIN|derrick henry"].t, /24 rush yds, 1 fumble lost/);
});
test("a pick-six counts for the defense and not against the other one, and two-point tries count for both players", () => {
  const s = scoreGame({ ...D, scoringPlays: [{ type: { text: "Interception Return Touchdown" }, text: "X 30 Yd Interception Return (Kick)", team: { abbreviation: "WSH" } }, { type: { text: "Passing Touchdown" }, text: "Khalil Shakir 9 Yd pass from Kirk Cousins (Kirk Cousins Pass to Khalil Shakir for Two-Point Conversion)", team: { abbreviation: "MIN" } }] });
  assert.equal(s["WSH|def"], undefined); assert.equal(s["WAS|def"].p, 2 + 2 + 2 + 6 + allowed(10)); assert.equal(s["MIN|def"].p, 4 + 2 + allowed(11));
  assert.equal(total(s["MIN|khalil shakir"]), 25.3); assert.equal(total(s["MIN|kirk cousins"]), 16.34);
});
test("time left and points allowed", () => {
  assert.deepEqual([leftOf("pre"), leftOf("in", 1, 900), leftOf("in", 3, 0), leftOf("in", 5, 300), leftOf("post", 4, 0)], [1, 1, 0.25, 0.04, 0]);
  assert.deepEqual([0, 6, 13, 20, 27, 34, 35].map(allowed), [10, 7, 4, 1, 0, -1, -4]);
});
test("a week: finished games are read once, and a failed game doesn't sink the rest", async () => {
  let reads = 0; const ev = (id, state) => ({ id, date: "2026-12-27T18:00:00Z", status: { period: 4, clock: 0, type: { state, shortDetail: "Final" } }, competitions: [{ competitors: [{ homeAway: "home", score: "10", team: { abbreviation: id === "a" ? "MIN" : "BUF" } }, { homeAway: "away", score: "17", team: { abbreviation: id === "a" ? "WSH" : "MIA" } }] }] });
  const f = async (u) => { if (u.includes("/scoreboard")) return new Response(JSON.stringify({ events: [ev("a", "post"), ev("b", "in")] })); if (u.includes("event=b")) return new Response("", { status: 500 }); reads++; return new Response(JSON.stringify(D)); };
  const o = { fetchImpl: f, store: null }; const x = await weekPoints(2026, 16, o); await weekPoints(2026, 16, o);
  assert.equal(reads, 1); assert.equal(x.failed, 1); assert.deepEqual([x.games.WAS.opp, x.games.WAS.oppScore, x.games.MIN.home, x.live], ["MIN", 10, true, true]); assert.ok(x.players["MIN|kirk cousins"]);
});
const src = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8"), { muParse, muFind, muNorm } = new Function(src.slice(src.indexOf("// MU-PARSE-START"), src.indexOf("// MU-PARSE-END")) + "\nreturn { muParse, muFind, muNorm };")();
const row = (l, s, r) => `${l[3]}\t\nPlayer Note\nP. x\n`.slice(0, 0) + `${l[3]}\tPlayer Note\n${l[0]}\n${l[1]}\nFinal (W) 20-9 vs SF\t${l[2]}\t${l[4]}\t${s}\t${r[4]}\t${r[2]}\tPlayer Note\n${r[0]}\n${r[1]}\nFinal (L) 10-17 vs WAS\t${r[3]}\n`;
const PAGE = `Yahoo Fantasy\nWeek 16: Dec 22 - Dec 28\nSean\nSean\n9 - 5 - 0 | 1st\n126.04\tvs.\t122.04\n134.32\tOrig Proj\t144.31\nYall can't take a joke\nhunter\n8 - 6 - 0 | 4th\nStats\tPlayer\tProj\tFan Pts\tPos\tFan Pts\tProj\tPlayer\tStats\n` +
  row(["P. Mahomes", "KC - QB", "18.08", "196 Pass Yds", "14.84"], "QB", ["K. Cousins", "Min - QB", "17.30", "231 Pass Yds, 1 Int", "14.34"]) + row(["C. McCaffrey", "SF - RB", "20.03", "20 Rush Yds", "9.70"], "RB", ["T. Pollard", "Ten - RB", "19.04", "51 Rush Yds", "20.50"]) + row(["S. Tucker", "TB - RB", "15.87", "", "21.90"], "W/R/T", ["J. Smith-Njigba", "Sea - WR", "22.01", "", "27.20"]) + row(["Vikings", "Min - DEF", "8.11", "4 Sack", "7.00"], "DEF", ["Ravens", "Bal - DEF", "7.65", "7 Sack", "8.00"]) + row(["A. St. Brown", "Det - WR", "12.00", "", "0.00"], "BN", ["J. Allen", "Buf - QB", "24.00", "", "-"]);
test("a copied Yahoo matchup page becomes two lineups", () => {
  const x = muParse(PAGE); assert.equal(x.week, 16); assert.deepEqual(x.names, ["Sean", "Yall can't take a joke"]);
  assert.deepEqual(x.sides.map((s) => s.map((p) => [p.slot, p.team, p.pos[0], p.yp])), [[["QB", "KC", "QB", 18.08], ["RB", "SF", "RB", 20.03], ["FLEX", "TB", "RB", 15.87], ["DEF", "MIN", "DEF", 8.11], ["BN", "DET", "WR", 12]], [["QB", "MIN", "QB", 17.3], ["RB", "TEN", "RB", 19.04], ["FLEX", "SEA", "WR", 22.01], ["DEF", "BAL", "DEF", 7.65], ["BN", "BUF", "QB", 24]]]);
  const pool = [["KC", "Patrick Mahomes", "QB"], ["SEA", "Jaxon Smith-Njigba", "WR"], ["DET", "Amon-Ra St. Brown", "WR"], ["SF", "Christian McCaffrey", "RB"], ["BUF", "Josh Allen", "QB"], ["JAC", "Jordan Allen", "QB"]].map((p) => [...p, "", muNorm(p[1])]), find = (p) => muFind(pool, p.raw, p.team, p.pos)?.[1];
  assert.deepEqual([x.sides[0][0], x.sides[0][1], x.sides[0][4], x.sides[1][2], x.sides[1][4]].map(find), ["Patrick Mahomes", "Christian McCaffrey", "Amon-Ra St. Brown", "Jaxon Smith-Njigba", "Josh Allen"]);
  assert.equal(muFind(pool, "Player Note Patrick Mahomes", "KC", ["QB"])[1], "Patrick Mahomes");
});
test("one team's page, empty slots, and text that isn't a lineup", () => {
  const one = muParse("Pos\tOffense\nQB\tPlayer Note\nPatrick Mahomes KC - QB\nSun 1:00 pm\nRB\tJames Cook Buf - RB\nBN\tDrake London Atl - WR\n"); assert.deepEqual(one.sides[0].map((p) => [p.slot, p.team]), [["QB", "KC"], ["RB", "BUF"], ["BN", "ATL"]]); assert.equal(one.sides[1].length, 0);
  const gap = muParse(PAGE.replace("T. Pollard\nTen - RB", "(Empty)")); assert.equal(gap.sides[0].length, 5); assert.deepEqual(gap.sides[1].map((p) => p.team), ["MIN", "SEA", "BAL", "BUF"]);
  assert.deepEqual(muParse("hello there").sides, [[], []]); assert.deepEqual(muParse("").sides, [[], []]);
});
