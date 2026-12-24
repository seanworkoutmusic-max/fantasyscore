import test from "node:test";
import assert from "node:assert/strict";
import { parseBox, liveGames, resetLive } from "../lib/live.js";
import { priceSlip, parseSlip, loadBoard, publicBoard, resetBoard, isHit } from "../lib/builder.js";
import { teamCode } from "../lib/kalshi.js";
import { resetLimiter, clearPrices } from "../lib/sgp.js";

const box = { boxscore: { players: [{ statistics: [{ names: ["MIN", "PTS", "FG", "3PT", "REB", "AST", "STL", "BLK"], athletes: [
  { athlete: { displayName: "Josh Hart" }, stats: ["18", "12", "5-8", "2-4", "6", "4", "1", "0"] }, { athlete: { displayName: "DNP Guy" }, stats: [] }] }] }] } };
test("team names: Hornets aren't the Nets", () => {
  assert.deepEqual(["Charlotte Hornets", "Brooklyn Nets", "Portland Trail Blazers", "LA Clippers", "Philadelphia 76ers"].map(teamCode), ["CHA", "BKN", "POR", "LAC", "PHI"]);
});
test("box score numbers are read by column name", () => {
  assert.deepEqual(parseBox(box), { "josh hart": { min: 18, pts: 12, threes: 2, reb: 6, ast: 4, stl: 1, blk: 0 } });
  assert.deepEqual(parseBox({}), {});
  assert.ok(isHit({ stat: "ra", n: 10 }, { reb: 6, ast: 4 })); assert.ok(!isHit({ stat: "ra", n: 11 }, { reb: 6, ast: 4 })); assert.ok(!isHit({ stat: "pts", n: 1 }, null));
});
test("live parlay drops legs that already hit and prices the rest from the live feed", async () => {
  for (const k of ["KALSHI_API_KEY_ID", "KALSHI_PRIVATE_KEY", "POLYMARKET_KEY_ID", "POLYMARKET_SECRET_KEY", "NOVIG_KEY_ID"]) delete process.env[k];
  process.env.ODDSBLAZE_API_KEY = "k"; resetBoard(); resetLimiter(); clearPrices(); resetLive();
  const start = Date.now() - 600_000, day = new Date(start).toLocaleDateString("en-CA", { timeZone: "America/New_York" }), json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
  const asked = [];
  const f = async (url, o) => {
    const u = new URL(url);
    if (u.host === "site.api.espn.com") return json(u.pathname.endsWith("summary") ? box : { events: [{ id: "1", date: new Date(start).toISOString(), status: { type: { state: "in", shortDetail: "3:24 - 2nd" } },
      competitions: [{ competitors: [{ homeAway: "home", score: "50", team: { displayName: "New York Knicks" } }, { homeAway: "away", score: "41", team: { displayName: "Utah Jazz" } }] }] }] });
    if (u.host === "odds.oddsblaze.com") return json({ events: u.searchParams.get("live") !== "true" ? [] : [{ live: true, date: new Date(start).toISOString(), teams: { away: { name: "Utah Jazz" }, home: { name: "New York Knicks" } },
      odds: [["Rebounds", 9.5], ["Assists", 9.5]].map(([m, line]) => ({ market: `Player ${m}`, price: "+200", sgp: m, player: { name: "Josh Hart" }, selection: { side: "Over", line } })) }] });
    asked.push(JSON.parse(o.body)); return json({ price: "+850" });
  };
  const opts = { fetchImpl: f, espn: async () => ({}), live: true }, d = publicBoard(await loadBoard(opts)), g = d.games[`${day}|UTA|NYK`];
  assert.equal(g.clock, "3:24 - 2nd"); assert.equal(g.home_score, 50); assert.equal(d.players[0].stats.pts, 12);
  const ev = [], slip = (...ls) => parseSlip(ls.map(([s, n]) => `${day}|UTA|NYK|josh hart|${s}|${n}`).join(";"));
  await priceSlip((e) => ev.push(e), slip(["pts", 10], ["reb", 10], ["ast", 10]), opts);
  assert.deepEqual(ev[0].hits, ["10+ points"]);
  const px = Object.fromEntries(ev.filter((e) => e.type === "price").map((e) => [e.id, e]));
  assert.equal(px.betmgm.odds, 850); assert.equal(px.betmgm.skips, undefined);
  assert.ok(asked.every((a) => a.length === 2));
  await assert.rejects(priceSlip(() => {}, slip(["pts", 10], ["reb", 5]), opts), /already hit/);
  const one = []; await priceSlip((e) => one.push(e), slip(["pts", 10], ["reb", 10]), opts);
  assert.equal(one.find((e) => e.id === "betmgm").odds, 200);
});
