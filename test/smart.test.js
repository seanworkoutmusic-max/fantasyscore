import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { findSmart, findSmartNfl, oddsBoard, offerProps, fairChance, sideLevels, takeOdds, remember } from "../lib/smart.js";

test("fair is the middle of the best bid and offer across exchanges", () => {
  const b = { kalshi: { over: [[0.17, 10]], under: [[0.80, 5]] }, polymarket: { over: [[0.16, 9]], under: [[0.81, 5]] } };
  assert.equal(+fairChance(b, "over").toFixed(3), 0.18); assert.equal(+fairChance(b, "under").toFixed(3), 0.82);
  assert.deepEqual(takeOdds({ kalshi: b.kalshi, novig: { over: [[0.2, 5]], under: [] } }), { kalshi: { over: 400, under: -488 }, novig: { over: null, under: -400 } });
  assert.deepEqual(sideLevels(b, "over").map((l) => l.ex), ["kalshi", "polymarket"]);
});
test("finds orders asking for less than a book pays, and nothing when no book beats them", async () => {
  for (const k of ["NOVIG_KEY_ID", "NOVIG_PRIVATE_KEY"]) delete process.env[k];
  Object.assign(process.env, { ODDSBLAZE_API_KEY: "k", KALSHI_API_KEY_ID: "id", KALSHI_PRIVATE_KEY: crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) });
  const start = Date.now() + 86400_000, day = new Date(start).toLocaleDateString("en-CA", { timeZone: "America/New_York" }), json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
  const [y, m, d] = day.split("-"), code = `${y.slice(2)}${["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][m - 1]}${d}CHAORL`, T = `KXNBAPTS-${code}-CHAKPORTER1-15`;
  const run = (fanatics) => findSmart({ espn: async () => ({}), fetchImpl: async (url) => {
    const u = new URL(url);
    if (u.host === "odds.oddsblaze.com") { const p = u.searchParams.get("sportsbook") === "fanatics" ? fanatics : "+410";
      return json({ events: [{ date: new Date(start).toISOString(), teams: { away: { name: "Charlotte Hornets" }, home: { name: "Orlando Magic" } }, odds: [{ market: "Player Points", price: p, player: { name: "Kevin Porter Jr." }, selection: { side: "Over", line: 14.5 } }] }] }); }
    if (u.pathname.endsWith("/markets")) return json({ markets: u.searchParams.get("series_ticker") !== "KXNBAPTS" ? [] : [{ ticker: T, floor_strike: 14.5, yes_sub_title: "Kevin Porter Jr.: 15+", yes_bid_dollars: "0.17", no_bid_dollars: "0.80" }] });
    if (u.pathname.endsWith("/orderbooks")) { assert.deepEqual(u.searchParams.getAll("tickers"), [T]); return json({ orderbooks: [{ ticker: T, orderbook_fp: { yes_dollars: [["0.1700", "1000.00"], ["0.1600", "100.00"], ["0.1400", "500.00"]], no_dollars: [["0.8000", "50.00"]] } }] }); }
    return json({}, 404);
  } });
  const [r, ...rest] = (await run("+550")).rows;
  assert.equal(rest.length, 0); assert.equal(r.side, "over"); assert.equal(r.line, 14.5); assert.equal(r.fair, 0.185);
  assert.equal(r.game.away, "CHA"); assert.equal(r.books.fanatics, 550);
  assert.equal(r.kalshi, `https://kalshi.com/markets/kxnbapts/event/${T.split("-").slice(0, 2).join("-").toLowerCase()}?marketTicker=${T}`);
  assert.deepEqual(r.take, { kalshi: { over: 400, under: -488 } });
  assert.deepEqual(r.levels[0], { ex: "kalshi", p: 0.17, odds: 488, win: 830, risk: 170 });
  assert.equal((await run("+450")).rows.length, 0);
});
test("a failed source keeps its last answer for a while instead of looking like removed lines", async () => {
  const mem = {}; let t = 0, n = 0; const now = () => t, get = (fn) => remember(mem, "k", 10, 100, fn, now);
  assert.equal(await get(async () => ++n), 1); t = 5; assert.equal(await get(async () => ++n), 1);
  t = 50; assert.equal(await get(async () => { throw new Error("429"); }), 1);
  t = 200; await assert.rejects(get(async () => { throw new Error("429"); }));
  assert.equal(await get(async () => ++n), 2);
});
test("NFL: live orders on Kalshi, Novig and Polymarket against the books, with what the player has so far", async () => {
  Object.assign(process.env, { NOVIG_KEY_ID: "n", NOVIG_PRIVATE_KEY: crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) }); delete process.env.POLYMARKET_KEY_ID;
  const start = Date.now() - 3600_000, day = new Date(start).toLocaleDateString("en-CA", { timeZone: "America/New_York" }), json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
  const [y, m, d] = day.split("-"), T = `KXNFLRSHYDS-${y.slice(2)}${["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][m - 1]}${d}NYGDET-NYGCSKATTEBO44-80`;
  const run = (games, has = 1) => findSmartNfl({ live: true, espn: async () => ({ "cam skattebo": { name: "Cam Skattebo", team: "NYG", photo: null } }), scores: async () => (games ? { "giants|lions": { clock: "6:27 - 1st", away_score: 0, home_score: 0, players: { "cam skattebo": { rush_yds: has } } } } : {}), fetchImpl: async (url) => {
    const u = new URL(url);
    if (u.host === "odds.oddsblaze.com") return json({ updated: new Date().toISOString(), events: [{ live: true, date: new Date(start).toISOString(), teams: { away: { name: "New York Giants" }, home: { name: "Detroit Lions" } }, odds: [{ market: "Player Rushing Yards", price: u.searchParams.get("sportsbook") === "fanatics" ? "+475" : "+300", player: { name: "Cam Skattebo" }, selection: { side: "Over", line: 79.5 } }] }] });
    if (u.pathname.endsWith("/markets") && u.host.includes("kalshi")) return json({ markets: u.searchParams.get("event_ticker")?.startsWith("KXNFLRSHYDS-") ? [{ ticker: T, floor_strike: 79.5, yes_sub_title: "Cam Skattebo: 80+", yes_ask_dollars: "0.24", yes_ask_size_fp: "90", no_ask_dollars: "0.79", yes_bid_size_fp: "77" }] : [] });
    if (u.pathname.endsWith("/orderbooks")) { assert.deepEqual(u.searchParams.getAll("tickers"), [T]); return json({ orderbooks: [{ ticker: T, orderbook_fp: { yes_dollars: [["0.2100", "77.00"]], no_dollars: [["0.7600", "90.00"]] } }] }); }
    return json({}, 404);
  } });
  const got = await run(true), [r, ...rest] = got.rows;
  assert.equal(rest.length, 0); assert.equal(got.league, "nfl"); assert.equal(r.league, "nfl"); assert.equal(r.has, 1); assert.equal(r.side, "over"); assert.equal(r.line, 79.5); assert.equal(r.fair, 0.225);
  assert.equal(r.books.fanatics, 475); assert.equal(r.team, "NYG"); assert.equal(r.game.clock, "6:27 - 1st"); assert.equal(r.ticker, T); assert.match(r.kalshi, new RegExp(T));
  assert.deepEqual(r.levels[0], { ex: "kalshi", p: 0.21, odds: 376, win: 61, risk: 16 });
  assert.equal((await run(true, 85)).rows.length, 0); // already over the line
  assert.deepEqual((await run(false)).rows, []);
});
test("an exchange offer on one side is read as a bid on the other", () => {
  const base = { g: "2026-12-28|NYG|DET", who: "malik nabers", name: "Malik Nabers", stat: "rec_yds", line: 69.5 };
  const [p] = Object.values(offerProps([{ ...base, side: "u", v: "novig", raw: 0.6, cost: 0.61, avail: 40 }, { ...base, side: "o", v: "novig", raw: 0.45, cost: 0.46, avail: 30 }, { ...base, side: "o", v: "betmgm", odds: 160, cost: 100 / 260 }, { ...base, who: "", side: "o", v: "betmgm", odds: 100, cost: 0.5 }]));
  assert.deepEqual(p.ex.novig, { over: 0.4, under: 0.55, book: { over: [[0.4, 40]], under: [[0.55, 30]] } }); assert.equal(p.odds.over.betmgm, 160); assert.equal(p.n, 70);
});
test("the odds table has every place both ways, the closest line where this one isn't posted, and what can be bet", () => {
  const mk = (n, over, under, ex = {}) => ({ n, odds: { over, under }, ex }), p = mk(15, { fanduel: 100, thescore: -105 }, { fanduel: -132 }), far = mk(40, { caesars: 900 }, {});
  const b = Object.fromEntries(oddsBoard(p, { polymarket: { over: [[0.37, 100], [0.35, 50], [0.1, 9999]], under: [[0.53, 10]] } }, [p, mk(14, { fanatics: -125, fanduel: -140 }, { fanatics: -105 }, { kalshi: { over: 0.5, under: 0.4 }, polymarket: { over: 0.5 } }), mk(16, { betmgm: 130 }, {}), far]).map(([v, ...x]) => [v, x]));
  assert.deepEqual(b.polymarket, [14.5, 113, -170, 5, 5, 63, 96]);
  assert.deepEqual(b.kalshi, [13.5, -150, -100]); assert.deepEqual(b.fanduel, [14.5, 100, -132]); assert.deepEqual(b.thescore, [14.5, -105, null]); assert.deepEqual(b.fanatics, [13.5, -125, -105]); assert.deepEqual(b.betmgm, [15.5, 130, null]);
  assert.equal(b.caesars, undefined); assert.equal(b.novig, undefined);
});
test("live NBA with no game on stops before reading any odds", async () => {
  process.env.ODDSBLAZE_API_KEY = "k"; let asked = 0; const d = await findSmart({ live: true, scores: async () => ({}), espn: async () => ({}), fetchImpl: async () => { asked++; return new Response("{}", { status: 404 }); } });
  assert.equal(d.games, 0); assert.deepEqual(d.rows, []); assert.equal(asked, 0);
});
