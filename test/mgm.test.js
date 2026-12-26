import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { parseMgm, safeTotal, mid, nearTotal, kalshiSide, buildMgmRows, runMgm } from "../lib/mgm.js";
import { resetLimiter, clearPrices } from "../lib/sgp.js";

const start = new Date(Date.now() + 86400_000).toISOString(), day = new Date(start).toLocaleDateString("en-CA", { timeZone: "America/New_York" }), gk = `${day}|DET|CHI`;
const feed = (extra = []) => ({ events: [{ date: start, teams: { away: { name: "Detroit Pistons" }, home: { name: "Chicago Bulls" } }, odds: [
  { market: "Player Double Double", price: "+195", sgp: "dd", player: { name: "Josh Giddey", team: { name: "Chicago Bulls" } }, selection: { side: "Yes" } },
  { market: "Player Double Double", price: "-250", sgp: "no", player: { name: "Josh Giddey", team: { name: "Chicago Bulls" } }, selection: { side: "No" } },
  { market: "Team Total Points", price: "-110", sgp: "t110", selection: { name: "Chicago Bulls", side: "Over", line: 110.5 } },
  { market: "Team Total Points", price: "-550", sgp: "t100", selection: { name: "Chicago Bulls", side: "Over", line: 100.5 } },
  { market: "Team Total Points", price: "+380", selection: { name: "Chicago Bulls", side: "Under", line: 100.5 } },
  { market: "Team Total Points", price: "-900", sgp: "opp", selection: { name: "Detroit Pistons", side: "Over", line: 95.5 } }, ...extra] }] });

test("takes the player's own team and the line closest to -900", () => {
  const g = parseMgm(feed(), "Player Double Double")[gk];
  assert.equal(g.players["josh giddey"].sgp, "dd");
  const t = safeTotal(g.totals.CHI);
  assert.deepEqual([t.line, t.odds, t.sgp], [100.5, -550, "t100"]);
  assert.ok(t.fair < t.p && t.fair > 0.78);
  assert.equal(safeTotal({ 90.5: { p: 0.96, sgp: "a" }, 95.5: { p: 0.905, sgp: "b" }, 100.5: { p: 0.8, sgp: "c" } }).line, 95.5);
  assert.equal(safeTotal({ 110.5: { p: 0.52, sgp: "a" } }), null);
});
test("wide or one-sided exchange markets are ignored", () => {
  assert.equal(mid(0.3, 0.34), 0.32); assert.equal(mid(0.05, 0.3), null); assert.equal(mid(null, 0.3), null); assert.equal(mid(0.3, null), null);
});
test("an exchange total may be a little harder, never easier", () => {
  assert.equal(nearTotal({ 98.5: {}, 102.5: { ticker: "x" } }, 100.5).line, 102.5);
  assert.equal(nearTotal({ 98.5: {}, 106.5: {} }, 100.5), null);
});
test("full scan: BetMGM parlay, then Novig, fair odds from other books", async () => {
  for (const k of ["KALSHI_API_KEY_ID", "KALSHI_PRIVATE_KEY"]) delete process.env[k];
  process.env.ODDSBLAZE_API_KEY = "k"; process.env.NOVIG_KEY_ID = "kid"; process.env.NOVIG_PRIVATE_KEY = crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });
  resetLimiter(); clearPrices();
  const ev = [], sent = [], json = (b, s = 200) => new Response(JSON.stringify(b), { status: s }), ts = Date.parse(start);
  const f = async (url, o) => {
    const u = new URL(url);
    if (u.host === "odds.oddsblaze.com") return json(["betmgm", "fanduel"].includes(u.searchParams.get("sportsbook")) ? feed() : { events: [] });
    if (u.host === "betmgm.sgp.oddsblaze.com") { sent.push(JSON.parse(o.body)); return json({ price: "+260" }); }
    if (u.pathname.endsWith("/markets") && u.host.includes("kalshi")) return json({ markets: [] });
    if (u.pathname === "/v3/types/markets") return json(["DOUBLE_DOUBLE"]);
    if (u.pathname === "/v3/catalog/markets") return json({ data: u.searchParams.get("marketType") === "TEAM_TOTAL" ? [{ description: "Chicago Bulls 101.5 TEAM_TOTAL", strike: 101.5, startsTs: ts, outcomes: [{ side: "OVER", outcomeId: "nt" }] }]
      : [{ marketId: "1", eventId: "e", description: "Josh Giddey 0.5 DOUBLE_DOUBLE", startsTs: ts, outcomes: [{ side: "OVER", outcomeId: "nd", bid: { price: "0.31" } }, { side: "UNDER", outcomeId: "x", bid: { price: "0.65" } }] }] });
    if (u.pathname.startsWith("/v3/catalog/events")) return json({ startsTs: ts });
    if (u.pathname.startsWith("/rfq")) { assert.deepEqual(JSON.parse(o.body).outcomeIds, ["nd", "nt"]); return json({ price: 0.25 }); }
    throw new Error("unexpected " + url);
  };
  await runMgm((e) => ev.push(e), { combo: "dd", fetchImpl: f, espn: async () => ({}) });
  const r = ev[0].rows[0];
  assert.deepEqual([ev[0].rows.length, r.alone, r.total.line, r.n], [1, 195, 100.5, 2]);
  assert.ok(r.prop_fair > 0.29 && r.prop_fair < 0.34 && r.fair < r.prop_fair);
  assert.deepEqual(sent, [["dd", "t100"]]);
  const px = Object.fromEntries(ev.filter((e) => e.type === "price").map((e) => [e.book, [e.odds, e.line]]));
  assert.deepEqual(px, { betmgm: [260, undefined], novig: [300, 101.5] });
  assert.equal(ev.at(-1).type, "done");
});
test("Kalshi team totals are read by game, team and line", () => {
  const k = kalshiSide([], [{ ticker: "KXNBATEAMTOTAL-26DEC26DETCHI-CHI101", floor_strike: 100.5 }]);
  assert.equal(k.totals["2026-12-26|DET|CHI|CHI"][100.5].ticker, "KXNBATEAMTOTAL-26DEC26DETCHI-CHI101");
});
test("triple-doubles can be built from the three legs", () => {
  const g = { [gk]: { start, players: { x: { name: "X", team: "CHI", legs: { pts: "p", reb: "r", ast: "a" } } }, totals: { CHI: { 100.5: { p: 0.85, sgp: "t" } } } } };
  const nov = { props: [{ key: "x", start: Date.parse(start), outcome: "o", fair: 0.05 }], totals: {} };
  assert.deepEqual(buildMgmRows(g, [], { props: {}, totals: {} }, nov, "td")[0].legs, ["p", "r", "a"]);
});
test("NFL: 1+ touchdown with the safest game total, nudged up for a higher-scoring game", async () => {
  const { tdGivenOver, kalshiNfl, novigNflMarkets } = await import("../lib/mgm.js"), g = `${day}|CLE|BAL`, P = (price, line, sgp) => ({ market: "Player Touchdowns", price, sgp, player: { name: "Harold Fannin Jr.", team: { name: "Cleveland Browns" } }, selection: { side: "Over", line } }), T = (price, line, side) => ({ market: "Total Points", price, sgp: side + line, selection: { side, line } });
  const m = parseMgm({ events: [{ date: start, teams: { away: { name: "Cleveland Browns" }, home: { name: "Baltimore Ravens" } }, odds: [P("+1400", 1.5, "two"), P("+230", 0.5, "one"), P("+9900", 2.5, "three"), T("-450", 32, "Over"), T("+325", 32, "Under"), T("-110", 42.5, "Over"), T("-110", 42.5, "Under")] }] }, "Player Touchdowns", Date.now(), "nfl");
  const pl = Object.values(m[g].players)[0]; assert.equal(pl.sgp, "one");
  const code = (() => { const d = new Date(day + "T12:00:00Z"); return String(d.getUTCFullYear()).slice(2) + d.toLocaleString("en-US", { month: "short", timeZone: "UTC" }).toUpperCase() + String(d.getUTCDate()).padStart(2, "0") + "CLEBAL"; })();
  const kal = kalshiNfl([{ ticker: `KXNFLTD-${code}-CLEHFANNIN44-1`, floor_strike: 0.5, yes_sub_title: "Harold Fannin Jr.: 1+", yes_bid_dollars: "0.27", no_bid_dollars: "0.71" }], [{ ticker: `KXNFLTOTAL-${code}-33`, floor_strike: 32.5 }]);
  const nov = novigNflMarkets([{ marketType: "MONEY", eventId: "e", startsTs: Date.parse(start), outcomes: [{ side: "AWAY", name: "CLE" }, { side: "HOME", name: "BAL" }] }, { marketType: "TOTAL", eventId: "e", strike: 33.5, startsTs: Date.parse(start), outcomes: [{ side: "OVER", outcomeId: "t" }, { side: "UNDER", outcomeId: "u" }] },
    { marketType: "TOUCHDOWNS", eventId: "e", strike: 0.5, startsTs: Date.parse(start), description: "Harold Fannin Jr. 0.5 TOUCHDOWNS", outcomes: [{ side: "OVER", outcomeId: "p", bid: { price: "0.27" } }, { side: "UNDER", outcomeId: "q", bid: { price: "0.71" } }] }]);
  const [r] = buildMgmRows(m, [], kal, nov, "nfltd");
  assert.deepEqual([r.total.line, r.legs, r.alone, r.kalshi.line, r.novig.ids], [32, ["one"], 230, 32.5, ["p", "t"]]);
  assert.ok(Math.abs(r.prop_fair - 0.28) < 1e-9);
  assert.ok(r.fair > r.prop_fair * r.total.fair && r.fair < r.prop_fair, String(r.fair));
  assert.equal(tdGivenOver(0.3, { line: 45, fair: 0.4 }, { 45: { p: 0.45 } }), 0.3);
});
