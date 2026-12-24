import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { findSmart, fairChance, sideLevels, takeOdds, remember } from "../lib/smart.js";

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
