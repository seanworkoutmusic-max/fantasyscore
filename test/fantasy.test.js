import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePicks, fromScore, consensus, weekOf, mainLine, bookMean, parseFantasy, gameLines, projections, complete, fantasy } from "../lib/fantasy.js";

const now = Date.parse("2026-12-28T08:00:00Z"), W16 = "2026-12-29T01:15:00Z", W17 = "2027-01-03T18:00:00Z";
const o = (market, sel, price, player) => ({ market, selection: sel, price, ...(player ? { player: { name: player } } : {}) });
const two = (m, n, line, a, b) => [o(m, { name: n, side: "Over", line }, a, n), o(m, { name: n, side: "Under", line }, b, n)];
const game = (date, away, home, hs, tot, extra = []) => ({ date, teams: { away: { name: away }, home: { name: home } }, odds: [o("Point Spread", { name: home, line: hs }, "-110"), o("Point Spread", { name: away, line: -hs }, "-110"), o("Point Spread", { name: home, line: hs - 7 }, "+300"), o("Point Spread", { name: away, line: -hs + 7 }, "-400"),
  o("Total Points", { side: "Over", line: tot }, "-108"), o("Total Points", { side: "Under", line: tot }, "-112"), o("Total Points", { side: "Over", line: 27.5 }, "-10000"), ...extra] });
const D = { events: [game(W16, "New York Giants", "Detroit Lions", -6.5, 50.5),
  game(W17, "Washington Commanders", "Jacksonville Jaguars", -3, 47, [...two("Player Passing Yards", "Trevor Lawrence", 250.5, "-110", "-110"), ...two("Player Receiving Yards", "Brian Thomas Jr.", 70.5, "-110", "-110"), o("Player Touchdowns", { side: "Over", line: 0.5 }, "+120", "Brian Thomas Jr."), o("Player Touchdowns", { side: "Over", line: 1.5 }, "+700", "Brian Thomas Jr."), o("Player Kicking Points", { side: "Over", line: 5.5 }, "-154", "Cam Little"), o("Player Kicking Points", { side: "Over", line: 7.5 }, "+155", "Cam Little")])] };
const R = { JAC: { "trevor lawrence": { name: "Trevor Lawrence", position: "QB", photo: "https://x/4360310.png" }, "brian thomas": { name: "Brian Thomas Jr.", position: "WR" }, "cam little": { name: "Cam Little", position: "PK" } }, WAS: { "matt gay": { name: "Matt Gay", position: "PK" } } };

test("NFL weeks", () => {
  assert.deepEqual([W16, W17, "2026-09-10T00:20:00Z", "2027-01-05T01:15:00Z", "2027-01-16T21:30:00Z", "2025-09-05T00:20:00Z"].map((d) => weekOf(Date.parse(d)).label), ["Week 16", "Week 17", "Week 1", "Week 17", "Wild Card", "Week 1"]);
  assert.equal(weekOf(Date.parse(W17)).season, 2026);
});
test("implied totals come from the main spread and total, not alternates", () => {
  const f = parseFantasy(D, now), [a, b] = gameLines([f, f]);
  assert.deepEqual([a.total, a.spread, a.implied], [50.5, -6.5, { away: 22, home: 28.5 }]);
  assert.deepEqual([b.away, b.home, b.implied, b.est], ["WAS", "JAC", { away: 22, home: 25 }, ["WAS", "JAC"]]);
  assert.equal(mainLine({ 3: { a: -110 } }), null);
});
test("projections: posted lines, marked estimates, and kickers without lines", () => {
  const f = parseFantasy(D, now), g = gameLines([f]), ps = Object.fromEntries(projections([f], g, R).map((p) => [p.key, p]));
  assert.ok(Math.abs(ps["trevor lawrence"].stats.pass_yds - 250.5) < 0.1); assert.deepEqual(ps["trevor lawrence"].est, ["pass_tds", "ints", "rush_yds", "tds"]);
  assert.equal(ps["trevor lawrence"].photo, "4360310");
  const wr = ps["brian thomas"]; assert.ok(Math.abs(wr.stats.tds - 0.55) < 0.01, String(wr.stats.tds)); assert.deepEqual(wr.est, ["receptions"]); assert.equal(wr.opp, "WAS");
  assert.ok(ps["cam little"].stats.kp > 5.5 && ps["cam little"].stats.kp < 7.5); assert.ok(!ps["cam little"].est.includes("kp"));
  assert.deepEqual([ps["matt gay"].stats.kp, ps["matt gay"].est.includes("kp")], [7.38, true]);
  assert.equal(complete("QB", { rush_yds: 20 }, 25), null); assert.equal(complete("RB", { tds: 0.4 }, 25), null);
  assert.equal(bookMean("rec_yds", { 150.5: { over: 900 } }), null);
});
test("a week is saved: kicked-off games stay listed", async () => {
  process.env.ODDSBLAZE_API_KEY = "k"; const db = {}, store = async (cs) => cs.map(([c, k, v]) => (c === "GET" ? db[k] ?? null : ((db[k] = v), "OK"))), fetchImpl = async () => new Response(JSON.stringify(D)), run = (t) => fantasy({ fetchImpl, now: t, rosterOf: async (x) => R[x] || {}, store });
  const a = await run(now); assert.deepEqual([a.weeks.map((w) => w.label), a.weeks[0].left, a.show], [["Week 16", "Week 17"], 1, "2026w16"]);
  const b = await run(Date.parse("2026-12-29T02:00:00Z")), w = b.weeks.find((x) => x.id === "2026w16"); assert.deepEqual([w.games[0].started, w.left, b.show], [true, 0, "2026w17"]);
});
test("posted team totals are used as they are, and never averaged into odd decimals", () => {
  const tt = (n, l, a, b) => [o("Team Total Points", { name: n, side: "Over", line: l }, a), o("Team Total Points", { name: n, side: "Under", line: l }, b)];
  const book = (l) => parseFantasy({ events: [game(W17, "Buffalo Bills", "Miami Dolphins", 14.5, 46.5, [...tt("Buffalo Bills", l, "-110", "-115"), ...tt("Buffalo Bills", 20.5, "-600", "+400")])] }, now);
  const [g] = gameLines([book(30.5), book(30.5), book(31.5)]); assert.deepEqual([g.implied.away, g.est, g.books.away], [30.5, ["MIA"], 3]);
  assert.equal(g.implied.home, 16); assert.deepEqual([consensus([44, 44.5]), consensus([44, 44.5, 44.5, 47]), consensus([])], [44, 44.5, null]);
});
test("PrizePicks: standard lines count, demons and goblins don't, and a Fantasy Score line alone still ranks a player", () => {
  const pick = (m, n, line, sides = ["Over", "Under"]) => sides.map((side) => o(m, { name: n, side, line }, "-119", n));
  const pp = parsePicks({ events: [{ date: W17, teams: { away: { name: "Washington Commanders" }, home: { name: "Jacksonville Jaguars" } }, odds: [...pick("Player Fantasy Score", "Brian Thomas Jr.", 15.5), ...pick("Player Receiving Yards", "Brian Thomas Jr.", 60.5), ...pick("Player Receiving Yards", "Brian Thomas Jr.", 99.5, ["Over"]), ...pick("Player Touchdowns", "Brian Thomas Jr.", 0.5), ...pick("Player Fantasy Score", "Trevor Lawrence", 17.5, ["Over"])] }] }, now);
  const g = gameLines([parseFantasy(D, now)]), ps = Object.fromEntries(projections([pp], g, R).map((p) => [p.key, p])), wr = ps["brian thomas"], qb = ps["trevor lawrence"];
  assert.equal(wr.pp, 15.5); assert.ok(Math.abs(wr.stats.rec_yds - 60.5) < 0.1); assert.ok(wr.est.includes("tds"));
  assert.equal(qb.pp, 17.5); assert.ok(qb.est.includes("pass_yds"));
  for (const pos of ["QB", "RB", "WR", "TE"]) { const { stats: s } = complete(pos, fromScore(pos, 15), 22.5), n = (k) => s[k] || 0, pts = 0.04 * n("pass_yds") + 4 * n("pass_tds") - n("ints") + 0.1 * (n("rush_yds") + n("rec_yds")) + 6 * n("tds") + n("receptions"); assert.ok(Math.abs(pts - 15) < 0.3, pos + pts); }
  const both = projections([parseFantasy(D, now), pp], g, R).find((p) => p.key === "brian thomas"); assert.ok(Math.abs(both.stats.rec_yds - 60.5) < 0.1); assert.ok(Math.abs(both.stats.tds - 0.55) < 0.01); // PrizePicks first, books for the rest
});
test("a PrizePicks game the books don't have is skipped, and swapped home teams still match", () => {
  const ev = (a, h, n) => ({ date: W17, teams: { away: { name: a }, home: { name: h } }, odds: ["Over", "Under"].map((side) => o("Player Receiving Yards", { name: n, side, line: 60.5 }, "-119", n)) });
  const pp = parsePicks({ events: [ev("Chicago Bears", "Dallas Cowboys", "Rome Odunze"), ev("Jacksonville Jaguars", "Washington Commanders", "Brian Thomas Jr.")] }, now), ps = projections([pp], gameLines([parseFantasy(D, now)]), R).filter((p) => p.pos !== "K");
  assert.deepEqual(ps.map((p) => [p.key, p.game]), [["brian thomas", "2026w17|WAS|JAC"]]);
});
test("PrizePicks rushing + receiving yards gives a back's receiving yards", () => {
  const p = (m, l) => ["Over", "Under"].map((side) => o(m, { name: "D'Andre Swift", side, line: l }, "-119", "D'Andre Swift"));
  const { props } = parsePicks({ events: [{ date: W17, teams: { away: { name: "Detroit Lions" }, home: { name: "Chicago Bears" } }, odds: [...p("Player Rushing Yards", 64.5), ...p("Player Rushing + Receiving Yards", 82.5)] }] }, now);
  assert.deepEqual(Object.keys(props["2026w17|DET|CHI"]["dandre swift"].stats.rec_yds), ["18"]);
});
