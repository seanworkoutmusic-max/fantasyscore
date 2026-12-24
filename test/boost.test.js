import test from "node:test";
import assert from "node:assert/strict";
import { buildBoostRows, runBoost } from "../lib/boost.js";
import { fanaticsLink, fanaticsParlayLink } from "../lib/outliers.js";
import { resetLimiter, clearPrices } from "../lib/sgp.js";

const day = new Date(Date.now() + 86400_000), leg = (s) => ({ sgp: s, p: 0.5 });
const mk = (ra) => ({ games: { "2030-01-01|DEN|LAL": { start: day.toISOString(), players: { "nikola jokic": { name: "Nikola Jokic", pts: { 9.5: leg("p") }, reb: { 9.5: leg("r") }, ast: { 9.5: leg("a") }, ra } } } } });
test("the extra leg is always guaranteed by the others", () => {
  const go = (...ls) => buildBoostRows({ fanatics: mk(Object.fromEntries(ls.map((l) => [l, leg("ra" + l)]))), betmgm: mk({}) }, {}, "ra10")[0];
  assert.equal(go(17.5, 19.5, 20.5, 24.5).extra, 20);
  assert.deepEqual(go(17.5, 19.5).boosted, ["r", "a", "ra19.5"]);
  assert.equal(go(17.5).extra, 18);
  assert.equal(go(20.5), undefined);
  assert.equal(go(9.5), undefined);
});
test("Fanatics parlay links keep every leg", () => {
  const slip = '{"legs":[{"eventId":"1","marketId":"2","selectionId":"3"},{"eventId":"1","marketId":"4","selectionId":"5"}]}';
  assert.equal(fanaticsLink({ mobile: `fanaticssportsbook://discover/?deep_link_sub1=${slip.replaceAll('"', "%22")}&deep_link_value=consume-betslip` }),
    `https://fanatics.onelink.me/5kut?deep_link_value=consume-betslip&deep_link_sub1=${encodeURIComponent(slip)}`);
});
test("leg links combine into one parlay link", () => {
  const l = (n) => ({ mobile: `fanaticssportsbook://x?deep_link_value=consume-betslip&deep_link_sub1=${encodeURIComponent(JSON.stringify({ legs: [{ eventId: "1", marketId: "m" + n, selectionId: "s" + n }] }))}` });
  assert.deepEqual(JSON.parse(new URL(fanaticsParlayLink([l(1), l(2), l(3)])).searchParams.get("deep_link_sub1")).legs.map((x) => x.selectionId), ["s1", "s2", "s3"]);
  assert.equal(fanaticsParlayLink([l(1), undefined]), null);
});
test("scan prices Fanatics with and without the free leg, and others without it", async () => {
  for (const k of ["KALSHI_API_KEY_ID", "KALSHI_PRIVATE_KEY", "POLYMARKET_KEY_ID", "POLYMARKET_SECRET_KEY"]) delete process.env[k];
  process.env.ODDSBLAZE_API_KEY = "k"; resetLimiter(); clearPrices();
  const sent = [], ev = [], json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
  const f = async (url, o) => {
    const u = new URL(url);
    if (u.host === "odds.oddsblaze.com") return json({ events: [{ date: day.toISOString(), teams: { away: { name: "Denver Nuggets" }, home: { name: "Los Angeles Lakers" } },
      odds: [["Rebounds", 9.5], ["Assists", 9.5], ["Rebounds + Assists", 19.5]].map(([m, line]) => ({ market: `Player ${m}`, price: "+100", sgp: m, player: { name: "Nikola Jokic" }, selection: { side: "Over", line } })) }] });
    const legs = JSON.parse(o.body), b = u.host.split(".")[0]; sent.push([b, legs.length]);
    return b === "draftkings" || b === "fanduel" ? json({ message: "Price not found" }, 404) : json({ price: b === "fanatics" ? (legs.length === 3 ? "+230" : "+165") : "+170" });
  };
  await runBoost((e) => ev.push(e), { fetchImpl: f, espn: async () => ({}) });
  const px = Object.fromEntries(ev.filter((e) => e.type === "price").map((e) => [e.book, e.odds]));
  assert.deepEqual(px, { fanatics: 230, plain: 165, betmgm: 170, betrivers: 170, draftkings: null, fanduel: null });
  assert.ok(sent.every(([b, n]) => b === "fanatics" || n === 2));
  assert.equal(ev.at(-1).type, "done");
});
