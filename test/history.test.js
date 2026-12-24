import test from "node:test";
import assert from "node:assert/strict";
import { trimSeries, parseEntries, parseCandles, propHistory, resetPlan } from "../lib/history.js";

test("keeps the price standing at the start of the window and drops repeats", () => {
  assert.deepEqual(trimSeries([[30, 105], [10, 100], [20, 102], [40, 105], [50, null]], 25), [[25, 102], [30, 105], [50, null]]);
  assert.deepEqual(trimSeries([[10, 100]], 25), [[25, 100]]);
  assert.deepEqual(trimSeries([], 25), []);
});
test("locked prices become gaps", () => {
  assert.deepEqual(parseEntries({ entries: [{ price: "+110", locked: false, timestamp: 5 }, { price: null, locked: true, timestamp: 6 }, { price: "-120", timestamp: 7 }] }), [[5, 110], [6, null], [7, -120]]);
});
test("Kalshi candles give the cost and the middle for either side", () => {
  const c = [{ end_period_ts: 60, yes_bid: { close_dollars: "0.5800" }, yes_ask: { close_dollars: "0.6000" } }, { end_period_ts: 120, yes_bid: { close_dollars: "0.0000" }, yes_ask: { close_dollars: "1.0000" } }, { end_period_ts: 180, yes_bid: { close_dollars: "0.3000" }, yes_ask: { close_dollars: "0.9700" } }];
  assert.deepEqual(parseCandles(c, "over"), { price: [[60000, -150], [120000, null], [180000, null]], fair: [[60000, 0.59], [120000, null], [180000, null]] });
  assert.deepEqual(parseCandles(c, "under").price[0], [60000, 138]); assert.equal(parseCandles(c, "under").fair[0][1], 0.41);
});
test("one book failing leaves the others, and the key never leaks", async () => {
  process.env.ODDSBLAZE_API_KEY = "secret";
  const now = 1e12, r = await propHistory({ ids: { fanatics: "A#b#c#d", betmgm: "B#b#c#d", nope: "x" } }, { now, fetchImpl: async (u) => {
    const id = new URL(u).searchParams.get("id");
    if (id[0] === "B") throw new Error("bad key secret");
    return new Response(JSON.stringify({ entries: [{ price: "+100", timestamp: now - 1000 }] }));
  } });
  assert.deepEqual(r.books, { fanatics: [[now - 1000, 100]] }); assert.deepEqual(r.failed, ["betmgm: bad key ***"]);
});
test("without a history plan, saved prices are used and OddsBlaze isn't asked again", async () => {
  resetPlan(); let calls = 0;
  const now = 2e12, o = { now, fetchImpl: async () => { calls++; return new Response('{"message":"Invalid plan"}', { status: 400 }); }, read: async () => ({ fanatics: [[now - 5000, 100]] }) };
  for (let i = 0; i < 2; i++) assert.deepEqual(await propHistory({ id: "x", ids: { fanatics: "A#b#c#d" } }, o).then((r) => [r.books, r.failed]), [{ fanatics: [[now - 5000, 100]] }, []]);
  assert.equal(calls, 1);
});
