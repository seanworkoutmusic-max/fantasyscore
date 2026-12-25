import test from "node:test";
import assert from "node:assert/strict";
import { parseBook, findOutliers, fanaticsLink, median, findLive } from "../lib/outliers.js";
import { parseNflBox, resetLive } from "../lib/live.js";

const date = new Date(Date.now() + 5 * 3600_000).toISOString();
const feed = (...odds) => ({ events: [{ date, teams: { away: { name: "OKC Thunder", abbreviation: "OKC" }, home: { name: "Pelicans", abbreviation: "NOP" } },
  odds: odds.map(([price, side = "Over", line = 39.5, market = "Player Points"]) => ({ market, price, player: { name: "Shai Gilgeous-Alexander", team: { abbreviation: "OKC" } }, selection: { side, line } })) }] });
const run = (fan, others) => findOutliers(Object.fromEntries([["fanatics", parseBook(fan, "nba", true)], ...Object.entries(others).map(([b, f]) => [b, parseBook(f, "nba")])]), "nba");

test("Shai 40+ at +1000 against +560 +540 +400 +450 is a big outlier", () => {
  const [r] = run(feed(["+1000"]), { draftkings: feed(["+560"]), fanduel: feed(["+540"]), betmgm: feed(["+400"]), caesars: feed(["+450"]) });
  assert.equal(r.n, 4); assert.equal(r.next, 560); assert.equal(r.prop, "points");
  assert.ok(r.ev > 0.5 && r.ev < 0.7, String(r.ev));
  assert.equal(r.beats, 0.6667);
});
test("needs two other books on the same line, and Fanatics must be the best price", () => {
  assert.equal(run(feed(["+1000"]), { draftkings: feed(["+500"]) }).length, 0);
  assert.equal(run(feed(["+1000"]), { draftkings: feed(["+500"]), fanduel: feed(["+500", "Over", 34.5]) }).length, 0);
  assert.equal(run(feed(["+1000"]), { draftkings: feed(["+500"]), fanduel: feed(["+500"]), betmgm: feed(["+1100"]) }).length, 0);
});
test("two-sided prices are devigged from both sides", () => {
  const two = feed(["-110"], ["-110", "Under"]);
  const [r] = run(feed(["+120"]), { draftkings: two, fanduel: two });
  assert.equal(r.fair, 0.5); assert.equal(r.ev, 0.1);
});
test("started games and unknown markets are skipped; median works", () => {
  const f = feed(["+100"], ["+100", "Over", 1.5, "Something Else"]);
  assert.equal(Object.keys(parseBook(f, "nba")).length, 1);
  f.events[0].date = "2020-01-01T00:00:00Z";
  assert.equal(Object.keys(parseBook(f, "nba")).length, 0);
  assert.equal(median([3, 1, 2]), 2); assert.equal(median([1, 2]), 1.5);
});
test("Fanatics links use the onelink form that opens from a browser", () => {
  const want = "https://fanatics.onelink.me/5kut?deep_link_value=consume-betslip&deep_link_sub1=%7B%22legs%22%3A%5B%7B%22eventId%22%3A%221%22%2C%22marketId%22%3A%222%22%2C%22selectionId%22%3A%223%22%7D%5D%7D";
  assert.equal(fanaticsLink({ mobile: "fanaticssportsbook://betslip?eventId=1&marketId=2&selectionId=3" }), want);
  assert.equal(fanaticsLink({ mobile: "fanaticssportsbook://x?d=" + encodeURIComponent('{"legs":[{"eventId":"1","marketId":"2","selectionId":"3"}]}') }), want);
  assert.equal(fanaticsLink({ mobile: "fanaticssportsbook://x" }), null);
});

const nfl = (...odds) => ({ updated: new Date().toISOString(), events: [{ live: true, date: new Date(Date.now() - 3600_000).toISOString(), teams: { away: { name: "Houston Texans", abbreviation: "HOU" }, home: { name: "Philadelphia Eagles", abbreviation: "PHI" } },
  odds: odds.map(([price, side, line, market = "Player Receiving Yards", name = "Nico Collins"]) => ({ market, price, player: { name, team: { abbreviation: "HOU" } }, selection: { side, line }, links: {} })) }] });
const summary = { boxscore: { players: [{ statistics: [
  { name: "receiving", keys: ["receptions", "receivingYards", "yardsPerReception", "receivingTouchdowns"], athletes: [{ athlete: { displayName: "Nico Collins" }, stats: ["3", "41", "13.7", "1"] }] },
  { name: "passing", keys: ["completions/passingAttempts", "passingYards", "x", "passingTouchdowns"], athletes: [{ athlete: { displayName: "C.J. Stroud" }, stats: ["9/14", "120", "8", "2"] }] }] }] } };
test("NFL box scores: catches, yards and touchdowns scored (not thrown)", () => {
  const b = parseNflBox(summary);
  assert.deepEqual([b["nico collins"].rec, b["nico collins"].rec_yds, b["nico collins"].tds], [3, 41, 1]);
  const qb = Object.values(b).find((r) => r.att); assert.deepEqual([qb.cmp, qb.att, qb.pass_yds, qb.pass_tds, qb.tds], [9, 14, 120, 2, 0]);
});
const world = (books, state = "in") => { const asked = []; return { asked, f: async (url) => {
  const u = new URL(url), json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
  if (u.host === "site.api.espn.com") return json(u.pathname.endsWith("summary") ? summary : { events: [{ id: "1", date: new Date().toISOString(), status: { type: { state, shortDetail: "3:24 - 2nd" } }, competitions: [{ competitors: [
    { homeAway: "home", score: "7", team: { displayName: "Philadelphia Eagles" } }, { homeAway: "away", score: "14", team: { displayName: "Houston Texans" } }] }] }] });
  asked.push(u.searchParams.get("sportsbook")); assert.equal(u.searchParams.get("live"), "true");
  const b = books[u.searchParams.get("sportsbook")]; return b ? json(b) : json({}, 429); } }; };
const goLive = async (books, state) => { process.env.ODDSBLAZE_API_KEY = "k"; resetLive(); const w = world(books, state); return { ...(await findLive("nfl", { fetchImpl: w.f })), asked: w.asked }; };
test("live NFL: finds the edge, shows score and yards so far, and reports books that failed", async () => {
  const two = nfl(["-110", "Over", 65.5], ["-110", "Under", 65.5]), d = await goLive({ fanatics: nfl(["+130", "Over", 65.5]), draftkings: two, fanduel: two });
  assert.equal(d.rows.length, 1); const [r] = d.rows;
  assert.equal(r.ev, 0.15); assert.equal(r.has, 41); assert.deepEqual([r.game.clock, r.game.away_score, r.game.home_score], ["3:24 - 2nd", 14, 7]);
  assert.equal(d.books.betmgm, "HTTP 429");
});
test("live: bets that already hit are dropped, the next line stays", async () => {
  const f = nfl(["+300", "Over", 0.5, "Player Touchdowns"], ["+900", "Over", 1.5, "Player Touchdowns"], ["+200", "Over", 2.5, "Player Receptions"]), m = nfl(["+100", "Over", 0.5, "Player Touchdowns"], ["+500", "Over", 1.5, "Player Touchdowns"], ["-200", "Over", 2.5, "Player Receptions"]);
  assert.deepEqual((await goLive({ fanatics: f, draftkings: m, fanduel: m })).rows.map((r) => [r.prop, r.line]), [["touchdowns", 1.5]]);
});
test("live: a slightly harder line elsewhere counts, an easier or far one doesn't", async () => {
  const at = (line) => nfl(["-110", "Over", line], ["-110", "Under", line]), fan = nfl(["+130", "Over", 65.5]);
  const [r] = (await goLive({ fanatics: fan, draftkings: at(67.5), fanduel: at(65.5) })).rows;
  assert.deepEqual(r.lines, { draftkings: 67.5 }); assert.equal(r.n, 2);
  assert.equal((await goLive({ fanatics: fan, draftkings: at(63.5), fanduel: at(65.5) })).rows.length, 0);
  assert.equal((await goLive({ fanatics: fan, draftkings: at(75.5), fanduel: at(65.5) })).rows.length, 0);
});
test("live: no odds requests when no game is on; old feeds are left out", async () => {
  const none = await goLive({}, "pre"); assert.equal(none.games, 0); assert.equal(none.asked.length, 0);
  const two = nfl(["-110", "Over", 65.5], ["-110", "Under", 65.5]), old = { ...two, updated: new Date(Date.now() - 300_000).toISOString() };
  const d = await goLive({ fanatics: nfl(["+130", "Over", 65.5]), draftkings: two, fanduel: old }); assert.equal(d.rows.length, 0); assert.match(d.books.fanduel, /s old/);
});

test("Over 3.5 assists on Fanatics when everyone else is at 4.5: picked up, and shown as a middle", () => {
  const A = "Player Assists", m = feed(["+105", "Over", 4.5, A], ["-130", "Under", 4.5, A]);
  const [r] = run(feed(["-130", "Over", 3.5, A]), { draftkings: m, fanduel: m, betmgm: m });
  assert.deepEqual(r.lines, { draftkings: 4.5, fanduel: 4.5, betmgm: 4.5 }); assert.ok(r.ev > 0.05 && r.ev < 0.25, String(r.ev));
  assert.equal(r.middle.l, 4.5); assert.equal(r.middle.o, -130); assert.ok(r.middle.hit > 0.12 && r.middle.hit < 0.22, String(r.middle.hit)); assert.ok(r.middle.roi < 0 && r.middle.roi > -0.13);
  assert.equal(run(feed(["+130"]), { draftkings: feed(["-110"], ["-110", "Under"]), fanduel: feed(["-110"], ["-110", "Under"]) })[0].middle, undefined);
});
test("chances between lines", async () => {
  const { overChance, curve, gameCurve } = await import("../lib/middle.js");
  assert.ok(Math.abs(curve("ast", 0.5, 4.5)(4.5) - 0.5) < 0.001); assert.equal(curve("ast", 0.5, 4.5, 4)(3.5), 1); // already has 4
  assert.ok(Math.abs(overChance("rec_yds", 60, 60) - 0.49) < 0.02); const f = gameCurve("nba", "margin", 0.5, -6.5); assert.ok(Math.abs(f(-6.5) - 0.5) < 0.001 && f(6.5) < 0.2);
});

test("the books' own odds at both lines beat the estimate, and far or near-zero yard lines aren't guessed", async () => {
  const { chances, curve, bestMiddles } = await import("../lib/middle.js"), shape = (p, l) => curve("rec_yds", p, l);
  const f = chances([{ line: 0.5, p: 0.48 }, { line: 9.5, p: 0.28 }], shape); assert.ok(Math.abs(f(0.5) - f(9.5) - 0.2) < 1e-9);
  assert.equal(chances([{ line: 0.5, p: 0.48 }], shape)(9.5), null); assert.equal(chances([], shape), null);
  assert.equal(bestMiddles("rec_yds", "over", 0.5, 0.517, [{ b: "x", l: 9.5, o: -290, c: 0.744 }], f).length, 0);
  assert.equal(bestMiddles("rec_yds", "over", 39.5, 0.4, [{ b: "x", l: 79.5, o: -110, c: 0.5 }], () => 0.4).length, 0); // too far apart
});
