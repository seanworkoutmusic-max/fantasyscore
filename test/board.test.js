import { test } from "node:test";
import assert from "node:assert/strict";
import { devig, poissonMean, poissonOver, statMean, invNorm } from "../lib/model.js";

test("math", () => {
  assert.ok(Math.abs(devig(-110, -110) - 0.5) < 1e-9);
  const lam = poissonMean(4.5, 0.5);
  assert.ok(Math.abs(poissonOver(lam, 4.5) - 0.5) < 1e-6);
  assert.ok(Math.abs(invNorm(0.975) - 1.95996) < 1e-4);
  assert.ok(Math.abs(statMean("anytime", "tds", 0.5, 0.4) + Math.log(0.6)) < 1e-9);
  // matches the Python version used on Comboscanner
  // even odds project to exactly the line
  assert.equal(statMean("yards", "rec_yds", 110.5, 0.5), 110.5);
  assert.equal(statMean("count", "receptions", 6.5, 0.5), 6.5);
  assert.ok(statMean("yards", "rec_yds", 110.5, devig(-115, -105)) > 110.5 && statMean("yards", "rec_yds", 110.5, devig(-115, -105)) < 113);
});

const ob = (name, market, line, over, under) => [
  { market, price: over, selection: { name, side: "Over", line } },
  ...(under == null ? [] : [{ market, price: under, selection: { name, side: "Under", line } }]),
];
const OB = { events: [{ date: "2026-12-06T18:00:00Z", teams: { away: { abbreviation: "GB" }, home: { abbreviation: "DET" } }, odds: [
  ...ob("Amon-Ra St. Brown", "Player Receptions", 7.5, "-125", "+105"),
  ...ob("Amon-Ra St. Brown", "Player Receptions", 9.5, "+250", "-350"), // alt line, ignored
  ...ob("Amon-Ra St. Brown", "Player Receiving Yards", 84.5, "-115", "-105"),
  ...ob("Amon-Ra St. Brown", "Player Touchdowns", 0.5, "+125"),
  ...ob("Jared Goff", "Player Passing Yards", 262.5, "-115", "-105"),
  ...ob("Jared Goff", "Player Passing Touchdowns", 1.5, "-185", "+150"),
] }] };
const PP = { data: [
  { attributes: { stat_type: "Fantasy Score", odds_type: "standard", line_score: 15.5, description: "GB" }, relationships: { new_player: { data: { id: "1" } } } },
  { attributes: { stat_type: "Fantasy Score", odds_type: "demon", line_score: 22.5, description: "GB" }, relationships: { new_player: { data: { id: "1" } } } },
  { attributes: { stat_type: "Fantasy Score", odds_type: "standard", line_score: 18, description: "GB" }, relationships: { new_player: { data: { id: "2" } } } },
  { attributes: { stat_type: "Fantasy Score", odds_type: "standard", line_score: 9.5, description: "DET" }, relationships: { new_player: { data: { id: "3" } } } },
], included: [
  { type: "new_player", id: "1", attributes: { display_name: "Amon-Ra St. Brown", team: "DET", position: "WR" } },
  { type: "new_player", id: "2", attributes: { display_name: "Jared Goff", team: "DET", position: "QB" } },
  { type: "new_player", id: "3", attributes: { display_name: "Jayden Reed", team: "GB", position: "WR" } },
] };

test("api end to end", async () => {
  process.env.ODDSBLAZE_API_KEY = "x";
  process.env.BOOKS = "draftkings,betmgm";
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("prizepicks.com")) return { ok: true, json: async () => PP };
    if (String(url).includes("espn.com")) return String(url).includes("/det/") ? { ok: true, json: async () => ({ athletes: [{ items: [
      { fullName: "Amon-Ra St. Brown", headshot: { href: "https://a.espncdn.com/i/headshots/nfl/players/full/4374302.png" }, position: { abbreviation: "WR" } }] }] }) } : { ok: false, status: 404 };
    if (String(url).includes("sportsbook=betmgm")) return { ok: false, status: 404 };
    return { ok: true, json: async () => OB };
  };
  const { default: handler } = await import("../api/board.js");
  let out, code;
  await handler({}, { setHeader() {}, status(c) { code = c; return this; }, json(o) { out = o; } });
  assert.equal(code, 200, JSON.stringify(out));
  assert.deepEqual(out.rows.map((r) => r.player), ["Amon-Ra St. Brown"]);
  assert.deepEqual(out.waiting.map((w) => [w.player, w.missing]), [["Jared Goff", ["INT", "Rush yds", "Rush/Rec TD"]]]);
  assert.deepEqual(out.unmatched, ["Jayden Reed"]);
  const wr = out.rows.find((r) => r.player === "Amon-Ra St. Brown");
  assert.equal(wr.line, 15.5);
  assert.match(wr.photo, /headshots/);
  assert.equal(wr.breakdown.find((b) => b.stat === "Rec").books, 1);
  assert.ok(wr.breakdown.find((b) => b.stat === "Rec").mean < 8.5, "alt line should not be used");
  assert.equal(out.books.betmgm, "HTTP 404");
  assert.equal(out.games[0].key, "GB@DET");
});

test("sportsgameodds fallback when PrizePicks blocks", async () => {
  process.env.SPORTSGAMEODDS_API_KEY = "y";
  const SGO = { data: [{ status: { startsAt: "2026-12-06T18:00:00Z" },
    teams: { home: { teamID: "DET_NFL", names: { short: "DET" } }, away: { teamID: "GB_NFL", names: { short: "GB" } } },
    players: { P1: { name: "Amon-Ra St. Brown", teamID: "DET_NFL" } },
    odds: { a: { sideID: "over", statID: "fantasyScore", playerID: "P1", byBookmaker: { prizepicks: { overUnder: "15.5", available: true, deeplink: "https://app.prizepicks.com/?projections=17778021-o-15.5" } } } } }] };
  globalThis.fetch = async (url) => {
    url = String(url);
    if (url.includes("prizepicks.com")) return { ok: false, status: 403 };
    if (url.includes("sportsgameodds")) return { ok: true, json: async () => SGO };
    return { ok: true, json: async () => OB };
  };
  const { prizepicksLines } = await import("../lib/sources.js?fresh");
  const pp = await prizepicksLines();
  assert.equal(pp.source, "SportsGameOdds (PrizePicks)");
  assert.deepEqual(pp.rows.map((r) => [r.player, r.team, r.opp, r.line, r.token]), [["Amon-Ra St. Brown", "DET", "GB", 15.5, "17778021-o-15.5"]]);
});

test("per-book odds detail", async () => {
  delete process.env.SPORTSGAMEODDS_API_KEY;
  globalThis.fetch = async (url) => String(url).includes("prizepicks.com") ? { ok: true, json: async () => PP }
    : String(url).includes("sportsbook=betmgm") ? { ok: false, status: 404 } : { ok: true, json: async () => OB };
  const { default: handler } = await import("../api/board.js?detail");
  let out;
  await handler({}, { setHeader() {}, status() { return this; }, json(o) { out = o; } });
  const wr = out.rows.find((r) => r.player === "Amon-Ra St. Brown");
  assert.deepEqual(wr.odds.receptions.map(({ book, line, over, under }) => [book, line, over, under]), [["draftkings", 7.5, -125, 105]]);
  assert.equal(wr.odds.tds[0].over, 125);
  assert.equal(wr.odds.rec_yds[0].line, 84.5);
});

test("ppToken", async () => {
  const { ppToken } = await import("../lib/sources.js");
  assert.equal(ppToken("https://app.prizepicks.com/?projections=17785405-u-0.5"), "17785405-o-0.5");
  assert.equal(ppToken({ links: { desktop: "https://app.prizepicks.com/?projections=1-o-14.5&x=1" } }), "1-o-14.5");
  assert.equal(ppToken(null), null);
});
