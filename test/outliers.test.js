import test from "node:test";
import assert from "node:assert/strict";
import { parseBook, findOutliers, fanaticsLink, median } from "../lib/outliers.js";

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
