import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { split, defense, addReading, emptyLog, WeekLog, weekKey } from "../lib/weeklog.js";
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
const src = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8"), { muParse, muFind, muNorm, muSplit, muPlace, muSeries } = new Function(src.slice(src.indexOf("// MU-PARSE-START"), src.indexOf("// MU-PARSE-END")) + "\nreturn { muParse, muFind, muNorm, muSplit, muPlace, muSeries };")();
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
test("the text a browser really copies from Yahoo: name and team run together", () => {
  const x = muParse("Yahoo Sports\nSearch query\nWeek 16: Dec 22 - Dec 28\n \nSean\n--hidden--\n9 - 6 - 0 | 3rd\n75.24\nvs.\n75.20\n118.46\nOrig Proj\n118.09\nOther Team\n--hidden--\n9 - 6 - 0 | 2nd\nPlayers remaining 1\nStats\tPlayer\tProj\tFan Pts\tPos\tFan Pts\tProj\tPlayer\tStats\n\n141 Pass Yds, 2 Pass TD\n\t\nT. LawrenceJax - QB\nFinal (W) 30-24 @ DAL\n\t\n21.11\n\t\n14.64\n\tQB\t\n7.40\n\t\n19.25\n\t\nC. WilliamsChi - QB\nFinal (W) 21-19 vs GB\n\t\n120 Pass Yds\n\n\n20 Rush Yds\n\t\nC. McCaffreySF - RB\nFinal (L) 9-20 @ KC\n\t\n17.77\n\t\n7.20\n\tRB\t\n16.70\n\t\n17.44\n\t\nJ. Cook IIIBuf - RB\nFinal (W) 24-20 @ DEN\n\t\n124 Rush Yds\n\n\n6 Rec, 59 Rec Yds\n\t\nJ. JeffersonMin - WR\nFinal (L) 10-17 vs WAS\n\t\n16.01\n\t\n8.90\n\tWR\t\n5.10\n\t\n13.30\n9.06\n\t\nM. NabersNYG - WR\n3rd 2:52, 0-14  @ DET\n\t\n3 Rec\n\n\n5 Rec\n\t\nH. Fannin Jr.Cle - TE\nFinal (L) 20-23 @ BAL\n\t\n10.17\n\t\n8.40\n\tTE\t\n3.20\n\t\n12.84\n\t\nT. McBrideAri - TE\nQ\nFinal (L) 16-41 @ NO\n\t\n2 Rec\n\n\n1 Rec\n\t\nA. St. BrownDet - WR\n3rd 2:52, 14-0  vs NYG\n\t\n15.53\n13.12\n\t\n8.50\n\tW/R/T\t\n14.00\n\t\n13.95\n\t\nD. VeleNO - WR\nFinal (W) 41-16 vs ARI\n\t\n2 Rec\n\n\n4 Sack, PA 14-20\n\t\nVikingsMin - DEF\nFinal (L) 10-17 vs WAS\n\t\n8.11\n\t\n7.00\n\tDEF\t\n9.00\n\t\n8.23\n\t\nTexansHou - DEF\nFinal (W) 17-13 @ PHI\n\t\n3 Sack\n\n\t\t\n118.46\n\t\n75.24\n\tTOTAL\t\n75.20\n\t\n118.09\n\t\t\nStats\tPlayer\tProj\tFan Pts\tPos\tFan Pts\tProj\tPlayer\tStats\n\n225 Pass Yds\n\t\nC. WardTen - QB\nFinal (L) 10-16 @ LV\n\t\n19.35\n\t\n9.50\n\tBN\t\n-\n\t\n0.00\n\t\nT. ShoughNO - QB\nO\nFinal (W) 41-16 vs ARI\n\t\n\n\n\t\nEmpty\n\t\n-\n\t\n-\n\tIR\t\n-\n\t\n0.00\n\t\nD. AdamsLAR - WR\nIR-R\nFinal (L) 13-20 @ SEA\n\t\nNote: Week 16 stats may change\nWeek 16 Matchups\nThird Team\n--hidden--\n12 - 3 - 0 | 1st\n");
  assert.equal(x.week, 16); assert.deepEqual(x.names.slice(0, 2), ["Sean", "Other Team"]);
  assert.deepEqual(x.sides[0].map((p) => [p.slot, p.raw, p.team, p.yp]), [["QB", "T. Lawrence", "JAC", 21.11], ["RB", "C. McCaffrey", "SF", 17.77], ["WR", "J. Jefferson", "MIN", 16.01], ["TE", "H. Fannin Jr.", "CLE", 10.17], ["FLEX", "A. St. Brown", "DET", 15.53], ["DEF", "Vikings", "MIN", 8.11], ["BN", "C. Ward", "TEN", 19.35]]);
  assert.deepEqual(x.sides[1].map((p) => [p.slot, p.raw, p.team, p.yp]), [["QB", "C. Williams", "CHI", 19.25], ["RB", "J. Cook III", "BUF", 17.44], ["WR", "M. Nabers", "NYG", 13.3], ["TE", "T. McBride", "ARI", 12.84], ["FLEX", "D. Vele", "NO", 13.95], ["DEF", "Texans", "HOU", 8.23], ["BN", "T. Shough", "NO", 0], ["IR", "D. Adams", "LAR", 0]]);
  const y = muParse("Week 16\nPos\tOffense\tAction\tBye\tFan Pts\nQB\t\nJoe Burrow\nNew Player Note\nCin - QB\nFinal W 41-23 @ Ind\n\t6\t21.48\nWR\t\nA.J. Brown\nIR\nNo new player Notes\nNE - WR\nFinal L 10-13 @ Sea\n\t6\t4.10\nRB\t\nKenny GainwellIR\nPlayer Note\nTB - RB\nBN\t\nJames Cook III\nVideo Forecast\nPlayer Note\nBuf - RB\n");
  assert.deepEqual(y.sides[0].map((p) => [p.slot, p.raw, p.team]), [["QB", "Joe Burrow", "CIN"], ["WR", "A.J. Brown", "NE"], ["RB", "Kenny Gainwell", "TB"], ["BN", "James Cook III", "BUF"]]);
});
test("team pictures sent by the bookmark: only Yahoo's hosts, and text without any still works", () => {
  const x = muSplit("page" + "\n@@PICS@@" + JSON.stringify([["Sean", "https://s.yimg.com/a.png"], ["B", "https://yahoofantasysports-res.cloudinary.com/b.jpg"], ["C", "https://evil.test/c.png"], ["D", "javascript:alert(1)"], ["E", "https://notyimg.com/e.png"], null]));
  assert.deepEqual(x, { text: "page", pics: { Sean: "https://s.yimg.com/a.png", B: "https://yahoofantasysports-res.cloudinary.com/b.jpg" } });
  assert.deepEqual(muSplit("page"), { text: "page", pics: {} }); assert.deepEqual(muSplit("page\n@@PICS@@[[").pics, {});
});
test("one team's page: whose it is, the week, and Yahoo's projection", () => {
  const x = muParse("8-7-0\n5th Place\n117.26\nProj Points\n \nWeek 16 vs Someone \u2022 5th\nBlindside Ryan's Offense roster for week 17.\n \n\t\nPos\n\t\nOffense\n\t\nBye\n\t\nFan Pts\n\t\nProj Pts\n\t\nQB\n\t\nBrock PurdyVideo ForecastPlayer Note\nSF - QB\nSun 4:25 pm vs Phi\n\t\n8\n\t\n\u2013\n\t\n22.42\n\t\n-\n\t\n74%\n\t\n\n\nRB\n\t\nBijan RobinsonONew Player Note\nAtl - RB\nSun 1:00 pm vs NO\n\t\n11\n\t\n5.10\n\t\n18.69\n\t\nBN\n\t\nDJ MooreQVideo ForecastNew Player Note\nBuf - WR\n\t\n\u2013\n\t\n12.37\n\t\nBlindside Ryan's Defense/Special Teams roster for week 17.\nDEF\n\t\n49ersNo new player Notes\nSF - DEF\n\t\n\u2013\n\t\n8.54\n");
  assert.deepEqual([x.week, x.names, x.one], [17, ["Blindside Ryan"], true]);
  assert.deepEqual(x.sides[0].map((p) => [p.slot, p.raw, p.team, p.yp]), [["QB", "Brock Purdy", "SF", 22.42], ["RB", "Bijan Robinson", "ATL", 18.69], ["BN", "DJ Moore", "BUF", 12.37], ["DEF", "49ers", "SF", 8.54]]);
});
test("adding one team builds the right matchup", () => {
  const T = (name, k = name) => ({ name, players: [{ key: k, yp: 9 }] }), all = { "2026w16": { a: T("Sean"), b: T("Joker") } }, names = (x) => [x.week, x.a.name, x.b.name];
  const n = muPlace(all, "2026w16", T("Ryan"), true); assert.deepEqual(names(n), ["2026w17", "Sean", "Ryan"]); assert.deepEqual(n.a.players, [{ key: "Sean" }]); // last week's projection isn't carried over
  assert.deepEqual(names(muPlace(all, "2026w17", T("Ryan"), false)), ["2026w17", "Sean", "Ryan"]);
  assert.deepEqual(names(muPlace(all, "2026w16", T("Ryan"), false)), ["2026w16", "Sean", "Ryan"]); // before kickoff it's a new opponent
  assert.deepEqual(names(muPlace(all, "2026w16", T("Joker"), true)), ["2026w16", "Sean", "Joker"]);
  const w17 = { ...all, "2026w17": { a: T("Sean"), b: T("Ryan") } }; assert.deepEqual(names(muPlace(w17, "2026w17", T("Sean", "new"), true)), ["2026w17", "Sean", "Ryan"]); assert.equal(muPlace(w17, "2026w17", T("Sean", "new"), true).a.players[0].key, "new");
  assert.deepEqual(names(muPlace(w17, "2026w17", T("Al"), true)), ["2026w17", "Sean", "Al"]);
  assert.deepEqual(names(muPlace({}, "2026w17", T("Sean"), false)), ["2026w17", "Sean", "Opponent"]);
});
const fnSrc = src.slice(src.indexOf("const fnPts = "), src.indexOf("\n", src.indexOf("const fnPts = "))), fnPts = new Function(fnSrc + "\nreturn fnPts;")();
test("the week log's projections match the page's, in every scoring", () => {
  for (const p of [{ pos: "WR", pp: 17.4, stats: { receptions: 6.1, rec_yds: 80 } }, { pos: "RB", stats: { rush_yds: 71.5, rec_yds: 20, tds: 0.62, receptions: 2.5 } }, { pos: "QB", stats: { pass_yds: 251, pass_tds: 1.6, ints: 0.7, rush_yds: 22, tds: 0.3 } }, { pos: "K", stats: { kp: 8.2 } }]) for (const ppr of [0, 0.5, 1]) { const [a, r] = split(p); assert.ok(Math.abs(a + ppr * r - fnPts(p, ppr)) < 0.02); }
  assert.equal(defense(21.5), 7.3);
});
test("the week log: only changes are saved, and a matchup is replayed from it", async () => {
  const W = (pts, implied = { home: 24, away: 20 }) => ({ id: "2026w17", season: 2026, week: 17, games: [{ home: "SF", away: "PHI", start: 1e12 + 7200e3, implied }], players: [{ team: "SF", key: "brock purdy", pos: "QB", pp: pts, stats: {} }, { team: "PHI", key: "jalen hurts", pos: "QB", pp: 20, stats: {} }] });
  let now = 1e12, pts = 20, db = {}, reads = 0; const g = { state: "pre", left: 1 }, live = { games: { SF: g, PHI: g }, players: {} };
  const rec = new WeekLog({ now: () => now, store: async (c) => c.map(([op, k, v]) => (op === "GET" ? db[k] ?? null : ((db[k] = v), "OK"))), lines: async () => ({ weeks: [W(pts)] }), points: async () => { reads++; return live; } });
  await rec.tick(); now += 60e3; await rec.tick(); let log = JSON.parse(db[weekKey("2026w17")]); assert.equal(log.t.length, 1); assert.equal(reads, 0);
  now = 1e12 + 3600e3; pts = 26; await rec.tick();
  now = 1e12 + 7200e3 + 1800e3; Object.assign(g, { state: "in", left: 0.5 }); live.players["PHI|jalen hurts"] = { p: 30, r: 0 }; await rec.tick(); log = JSON.parse(db[weekKey("2026w17")]);
  assert.equal(reads, 1); assert.deepEqual(log.p["SF|brock purdy"], [[0, 20, 0], [1, 26, 0]]); assert.equal(log.p["PHI|jalen hurts"].length, 1); assert.deepEqual(log.l.SF, [[2, 0.5]]); assert.deepEqual(log.p["PHI|def"], [[0, defense(24), 0]]);
  const x = (team, key, pos = "QB") => ({ p: { team, key, pos }, proj: null }), s = muSeries(log, [x("SF", "brock purdy")], [x("PHI", "jalen hurts")], 1, (a, b) => (a[0].now > b[0].now ? 1 : a[0].now < b[0].now ? 0 : 0.5));
  assert.deepEqual(s.map((r) => r.slice(1)), [[0.5, 20, 20], [1, 26, 20], [0, 13, 40]]); assert.equal(addReading(log, now), false);
  assert.deepEqual(muSeries(emptyLog(), [], [], 1, () => 0.5), []);
  assert.equal(muSeries(log, [{ p: { team: "GB", key: "new guy", pos: "WR", yp: 9 }, proj: 9 }], [], 1, () => 0.5)[0][2], 9); // no line: Yahoo's number
});
test("a blank spot on one side doesn't drop the other side's next player", () => {
  const cell = (n, m) => `\n\t\n${n}${m}\nFinal (W) 20-9 vs SF\n\t\n`, row = (l, s, r) => `\n20 Rush Yds${l ? cell(l, "") + "9.00\n\t\n8.00" : "\n\t\n\t\n-"}\n\t${s}\t\n${r ? "7.00\n\t\n6.00" + cell(r, "") + "3 Rec" : "-\n\t\n\n\t\n"}\n\n`;
  const x = muParse("Week 17\n" + row("L. JacksonBal - QB", "QB", "J. HurtsPhi - QB") + row("C. McCaffreySF - RB", "RB", null) + row("D. HenryBal - RB", "RB", "J. JacobsGB - RB") + row(null, "WR", "N. CollinsHou - WR") + row("C. OlaveNO - WR", "WR", "D. MooreBuf - WR"));
  assert.deepEqual(x.sides.map((s) => s.map((p) => p.slot + " " + p.raw)), [["QB L. Jackson", "RB C. McCaffrey", "RB D. Henry", "WR C. Olave"], ["QB J. Hurts", "RB J. Jacobs", "WR N. Collins", "WR D. Moore"]]);
});
test("the week log still saves the lines when live points fail, and says why", async () => {
  const db = {}, w = (id, start) => ({ id, season: 2026, week: 1, games: [{ home: "SF", away: "GB", start }], players: [{ team: "SF", key: "x", pos: "RB", pp: 9, stats: {} }] });
  const rec = new WeekLog({ now: () => 1e12, store: async (c) => c.map(([op, k, v]) => (op === "GET" ? db[k] ?? null : ((db[k] = v), "OK"))), lines: async () => ({ weeks: [w("a", 1e12 - 1000), w("b", 1e12 + 9e8)] }), points: async () => { throw new Error("ESPN down"); } });
  await assert.rejects(rec.tick(), /ESPN down/); assert.ok(db["fs:wl:b"]);
});
