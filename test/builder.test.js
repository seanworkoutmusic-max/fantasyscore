import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { splitLegs, parseSlip, priceSlip, loadBoard, publicBoard, resetBoard } from "../lib/builder.js";
import { resetLimiter, clearPrices } from "../lib/sgp.js";

const G = "2030-01-01|DEN|LAL", leg = (stat, n, key = "luka doncic") => ({ game: G, key, stat, n });
test("legs the others already guarantee are free", () => {
  const free = (...ls) => splitLegs(ls).free.map((l) => l.stat + l.n);
  assert.deepEqual(free(leg("reb", 10), leg("ast", 10), leg("ra", 20)), ["ra20"]);
  assert.deepEqual(free(leg("reb", 10), leg("ast", 10), leg("ra", 21)), []);
  assert.deepEqual(free(leg("pts", 10), leg("ra", 20), leg("pra", 30)), ["pra30"]);
  assert.deepEqual(free(leg("reb", 10), leg("ast", 10, "x"), leg("ra", 20)), []);
  assert.deepEqual(free(leg("pts", 30), leg("pa", 25)), ["pa25"]);
});
test("bad slips are refused", () => {
  assert.equal(parseSlip(`${G}|a b|reb|10;${G}|a b|ast|10`).length, 2);
  for (const s of ["", `${G}|a|reb|10`, `${G}|a|reb|10;${G}|a|reb|8`, `${G}|a|constructor|10;${G}|a|reb|8`, `${G}|a|reb|x;${G}|a|ast|8`]) assert.throws(() => parseSlip(s));
});
test("prices one triple-double at books and Novig, and Fanatics with the free leg too", async () => {
  for (const k of ["KALSHI_API_KEY_ID", "KALSHI_PRIVATE_KEY", "POLYMARKET_KEY_ID", "POLYMARKET_SECRET_KEY"]) delete process.env[k];
  Object.assign(process.env, { ODDSBLAZE_API_KEY: "k", NOVIG_KEY_ID: "n", NOVIG_PRIVATE_KEY: crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }) });
  resetBoard(); resetLimiter(); clearPrices();
  const start = Date.now() + 86400_000, day = new Date(start).toLocaleDateString("en-CA", { timeZone: "America/New_York" }), json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
  let asked;
  const f = async (url, o) => {
    const u = new URL(url), book = u.searchParams.get("sportsbook");
    if (u.host === "odds.oddsblaze.com") return json({ events: [{ date: new Date(start).toISOString(), teams: { away: { name: "Denver Nuggets" }, home: { name: "Los Angeles Lakers" } },
      odds: [["Points", 9.5], ["Rebounds", 9.5], ["Assists", 9.5], ["Rebounds + Assists", 19.5]].filter(([m]) => book !== "caesars" || m !== "Assists").map(([m, line]) => ({ market: `Player ${m}`, price: "+100", sgp: m, player: { name: "Luka Doncic" }, selection: { side: "Over", line } })) }] });
    if (u.pathname === "/v3/catalog/markets") return json({ items: [["POINTS", "9.5"], ["REBOUNDS", "9.5"], ["ASSISTS", "9.5"], ["TRIPLE_DOUBLE", "0.5"]].map(([t, strike]) => ({ description: `Luka Doncic ${strike} ${t}`, marketType: t, strike, status: "OPEN", startsTs: start, outcomes: [{ outcomeId: "o" + t, side: "OVER" }, { outcomeId: "u" + t, side: "UNDER", bid: { price: "0.9", qty: 5 } }] })) });
    if (u.pathname === "/rfq/v2/quote/unauthenticated") { asked = JSON.parse(o.body).outcomeIds; return json({ price: "0.1" }); }
    const n = JSON.parse(o.body).length, b = u.host.split(".")[0];
    return b === "fanatics" ? json({ price: n === 4 ? "+1200" : "+925" }) : b === "betmgm" ? json({ price: "+1000" }) : json({ message: "Price not found" }, 404);
  };
  const opts = { fetchImpl: f, espn: async () => ({}) }, d = publicBoard(await loadBoard(opts));
  assert.deepEqual(d.players[0].lines.reb, { 10: [-100, 9] });
  const ev = [];
  await priceSlip((e) => ev.push(e), parseSlip(["pts", "reb", "ast"].map((s) => `${day}|DEN|LAL|luka doncic|${s}|10`).join(";")), opts);
  const px = Object.fromEntries(ev.filter((e) => e.type === "price").map((e) => [e.id, e]));
  assert.equal(px.fanatics.odds, 925); assert.equal(px.fanatics_free.odds, 1200); assert.equal(px.betmgm.odds, 1000);
  assert.equal(px.novig.odds, 900); assert.equal(px.novig_td.odds, 900);
  assert.deepEqual(asked, ["oPOINTS", "oREBOUNDS", "oASSISTS"]);
  assert.deepEqual(px.caesars.missing, ["10+ assists"]); assert.match(px.fanduel.why, /No parlay price/); assert.ok(px.kalshi.missing);
  assert.equal(ev.at(-1).type, "done");
});
test("a near-certain leg a book doesn't post is left out and labelled", async () => {
  resetBoard(); resetLimiter(); clearPrices(); delete process.env.NOVIG_KEY_ID;
  const start = Date.now() + 86400_000, day = new Date(start).toLocaleDateString("en-CA", { timeZone: "America/New_York" }), json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
  const run = async (ptsPrice) => {
    resetBoard(); clearPrices();
    const f = async (url, o) => {
      const u = new URL(url), book = u.searchParams.get("sportsbook");
      if (u.host === "odds.oddsblaze.com") return json({ events: [{ date: new Date(start).toISOString(), teams: { away: { name: "Denver Nuggets" }, home: { name: "Los Angeles Lakers" } },
        odds: [["Points", book === "betmgm" ? 9.5 : 20.5, ptsPrice], ["Rebounds", 9.5, "+300"], ["Assists", 9.5, "+200"]].map(([m, line, price]) => ({ market: `Player ${m}`, price, sgp: m, player: { name: "Luka Doncic" }, selection: { side: "Over", line } })) }] });
      return json({ price: JSON.parse(o.body).length === 3 ? "+1000" : "+900" });
    };
    const ev = [];
    await priceSlip((e) => ev.push(e), parseSlip(["pts", "reb", "ast"].map((s) => `${day}|DEN|LAL|luka doncic|${s}|10`).join(";")), { fetchImpl: f, espn: async () => ({}) });
    return Object.fromEntries(ev.filter((e) => e.type === "price").map((e) => [e.id, e]));
  };
  const lock = await run("-3000");
  assert.equal(lock.betmgm.odds, 1000); assert.equal(lock.betmgm.skips, undefined);
  assert.equal(lock.fanatics.odds, 900); assert.deepEqual(lock.fanatics.skips, ["10+ points"]);
  assert.deepEqual((await run("-200")).fanatics.missing, ["10+ points"]);
});
