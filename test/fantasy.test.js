import { test } from "node:test";
import assert from "node:assert/strict";
import { weekOf, mainLine, bookMean, parseFantasy, gameLines, projections, complete, mergeWeek, fantasy } from "../lib/fantasy.js";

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
  assert.deepEqual([b.away, b.home, b.implied, b.books], ["WAS", "JAC", { away: 22, home: 25 }, 2]);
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
test("a week is saved: kicked-off games stay and line moves are remembered", async () => {
  process.env.ODDSBLAZE_API_KEY = "k"; const db = {}, store = async (cs) => cs.map(([c, k, v]) => (c === "GET" ? db[k] ?? null : ((db[k] = v), "OK"))), fetchImpl = async () => new Response(JSON.stringify(D)), run = (t) => fantasy({ fetchImpl, now: t, rosterOf: async (x) => R[x] || {}, store });
  const a = await run(now); assert.deepEqual([a.weeks.map((w) => w.label), a.weeks[0].left, a.show], [["Week 16", "Week 17"], 1, "2026w16"]);
  const b = await run(Date.parse("2026-12-29T02:00:00Z")), w = b.weeks.find((x) => x.id === "2026w16"); assert.deepEqual([w.games[0].started, w.left, b.show], [true, 0, "2026w17"]);
  const m = mergeWeek({ games: { x: { id: "x", start: now + 1, hist: [[1, 44, -3]] } }, players: {} }, [{ id: "x", start: now + 1, total: 45, spread: -3, implied: {} }], [], now); assert.equal(m.games.x.hist.length, 2);
});
