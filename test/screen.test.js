import test from "node:test";
import assert from "node:assert/strict";
import { polyParts } from "../lib/arbs.js";
import { oddsScreen, mainLine, statsOf } from "../lib/screen.js";

const start = new Date(Date.now() + 3 * 3600_000).toISOString(), g = `${new Date(start).toLocaleDateString("en-CA", { timeZone: "America/New_York" })}|LAR|SEA`;
const p = (side, line, price, market = "Player Rushing Yards", name = "Matthew Stafford") => ({ market, price, player: { name }, selection: { side, line }, links: { desktop: "https://x.com/" + price } });
const feed = (odds) => ({ updated: new Date().toISOString(), events: [{ live: false, date: start, teams: { away: { name: "Los Angeles Rams" }, home: { name: "Seattle Seahawks" } }, odds }] });
const books = { draftkings: feed([p("Over", 0.5, "+113"), p("Under", 0.5, "-150"), p("Over", 3.5, "+280"), p("Over", 220.5, "-110", "Player Passing Yards"), { market: "Moneyline", price: "+150", selection: { name: "Los Angeles Rams" } }, { market: "Point Spread", price: "-110", selection: { name: "Los Angeles Rams", line: 3.5 } }]), fanduel: feed([p("Over", 0.5, "+100"), p("Under", 0.5, "-130")]), "hard-rock": feed([p("Under", 5.5, "-300")]) };
const run = (o) => { process.env.ODDSBLAZE_API_KEY = "k"; return oddsScreen("nfl", { mem: {}, espn: async () => ({}), fetchImpl: async (url) => { const u = new URL(url), b = u.host === "odds.oddsblaze.com" && books[u.searchParams.get("sportsbook")]; return new Response(JSON.stringify(b || {}), { status: b ? 200 : 404 }); }, ...o }); };

test("one row per player at the main line, with every line listed and a searchable player list", async () => {
  const d = await run({ stat: "rush_yds" }), [r] = d.rows;
  assert.equal(d.rows.length, 1); assert.equal(r.id, `${g}|matthew stafford|rush_yds`); assert.equal(r.main, 0.5); assert.deepEqual(r.lines, [0.5, 3.5, 5.5]); assert.deepEqual(Object.keys(r.px), ["0.5"]);
  assert.deepEqual(r.px[0.5].o.draftkings, [113, "https://x.com/+113"]); assert.deepEqual(d.players, [["matthew stafford", "Matthew Stafford", "LAR @ SEA", ["rush_yds", "pass_yds"]]]);
});
test("one bet at all its lines, and one player across every market", async () => {
  const [r] = (await run({ id: `${g}|matthew stafford|rush_yds` })).rows; assert.deepEqual(Object.keys(r.px).map(Number).sort(), [0.5, 3.5, 5.5]); assert.equal(r.px[5.5].u["hard-rock"][0], -300);
  assert.deepEqual((await run({ who: "matthew stafford" })).rows.map((x) => x.stat).sort(), ["pass_yds", "rush_yds"]);
});
test("moneylines and spreads are separate rows; the main line prefers places posting both sides", async () => {
  assert.equal((await run({ stat: "ml" })).rows.length, 1); const [s] = (await run({ stat: "spread" })).rows; assert.equal(s.px[3.5].u.draftkings[0], -110);
  assert.equal(mainLine([{ line: 9.5, side: "o", v: "a", cost: 0.5 }, { line: 9.5, side: "o", v: "b", cost: 0.5 }, { line: 4.5, side: "o", v: "a", cost: 0.6 }, { line: 4.5, side: "u", v: "a", cost: 0.5 }]), 4.5);
  assert.ok(statsOf("nba").includes("pra"));
});

test("quarters, halves and team totals are their own bets, and a period winner is that team -0.5", async () => {
  const half = { draftkings: feed([{ market: "1st Half Moneyline", price: "+130", selection: { name: "Los Angeles Rams" } }, { market: "1st Half Total Points", price: "-110", selection: { side: "Over", line: 22.5 } }, { market: "1st Half Team Total Points", price: "+100", selection: { name: "Seattle Seahawks", side: "Over", line: 10.5 } }, p("Over", 99.5, "-110", "1st Half Player Passing Yards")]) };
  const via = { fetchImpl: async (url) => { const u = new URL(url), b = u.host === "odds.oddsblaze.com" && half[u.searchParams.get("sportsbook")]; if (b) assert.match(u.searchParams.get("market"), /^1st Half Moneyline,/); return new Response(JSON.stringify(b || {}), { status: b ? 200 : 404 }); }, per: "h1" };
  const [r] = (await run({ ...via, stat: "tt" })).rows; assert.equal(r.id, `${g}|@SEA|tt|h1`); assert.equal(r.tt, "SEA"); assert.equal(r.px[10.5].o.draftkings[0], 100);
  assert.equal((await run({ ...via, id: r.id })).rows[0].id, r.id); assert.equal((await run({ ...via, stat: "ml" })).rows.length, 1); assert.equal((await run({ ...via, stat: "ml", books: ["fanduel"] })).rows.length, 0);
  assert.deepEqual((await run({ ...via, stat: "pass_yds" })).players[0][3], ["pass_yds"]);
  const m = (sportsMarketType, team, line) => ({ slug: sportsMarketType + team, sportsMarketType, line, marketSides: [{ long: true, team: team ? { name: team } : undefined }], bestBidQuote: { value: "0.40" }, bestAskQuote: { value: "0.42" } });
  const parts = polyParts({ slug: "x", markets: [m("football_team_first_half_winner", "Seattle Seahawks"), m("football_team_first_half_winner", "Los Angeles Rams"), m("football_team_first_half_winner", ""), m("football_team_total_points", "Seattle Seahawks", 20.5), m("football_team_fourth_quarter_total", "", 9.5)] }, g, "nfl", false);
  assert.deepEqual(parts.h1.map((o) => [o.stat, o.side, o.line]), [["margin", "o", 0.5], ["margin", "u", 0.5], ["margin", "u", -0.5], ["margin", "o", -0.5]]); assert.equal(parts.x[0].team, "SEA"); assert.equal(parts.q4[0].line, 9.5); assert.equal(parts.game.length, 0);
});
