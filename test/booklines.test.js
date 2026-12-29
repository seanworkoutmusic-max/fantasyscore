import { test } from "node:test";
import assert from "node:assert/strict";
import { BookLines, legKey, moved, bookChances } from "../lib/booklines.js";

const T0 = Date.parse("2026-12-29T22:00:00Z"), START = "2026-12-30T00:00:00Z"; // 7pm in New York on the 29th
const mk = (ticker, floor_strike, yes_sub_title = "") => ({ ticker, floor_strike, yes_sub_title });
const PTS = legKey(mk("KXNBAPTS-26DEC29LALDEN-LALLDONCIC77-25", 24.5, "Luka Doncic: 25+"), "yes"), ML = legKey(mk("KXNBAGAME-26DEC29LALDEN-DEN", null, "Denver"), "yes");

test("a Kalshi leg becomes the same bet at a sportsbook", () => {
  assert.equal(PTS, "2026-12-29|LAL|DEN~luka doncic|pts|24.5|o"); assert.equal(ML, "2026-12-29|LAL|DEN~|ml|0|o");
  assert.equal(legKey(mk("KXNBAGAME-26DEC29LALDEN-LAL", null), "yes"), "2026-12-29|LAL|DEN~|ml|0|u");
  assert.equal(legKey(mk("KXNBASPREAD-26DEC29LALDEN-LAL7", 7.5), "no"), "2026-12-29|LAL|DEN~|spread|-7.5|o");
  assert.equal(legKey(mk("KXNBATEAMTOTAL-26DEC29LALDEN-DEN115", 114.5), "yes"), "2026-12-29|LAL|DEN~@DEN|tt|114.5|o");
  assert.equal(legKey(mk("KXNBAPTSPROT-26DEC29LALDEN-LALLDONCIC77-25", 24.5, "Luka Doncic: 25+"), "yes"), PTS);
  assert.equal(legKey(mk("KXNBA2D-26DEC29LALDEN-DENNJOKIC15", 0.5, "Nikola Jokic"), "yes"), null);
  assert.equal(legKey(mk("KXNBA1HTOTAL-26DEC29LALDEN-110", 109.5), "yes"), null);
});
test("the vig comes out, and only the same books count both times", () => {
  const got = bookChances([{ g: "g", who: "x", stat: "pts", line: 9.5, side: "o", cost: 0.6 }, { g: "g", who: "x", stat: "pts", line: 9.5, side: "u", cost: 0.6 }], new Set(["g~x|pts|9.5|o"]));
  assert.deepEqual(got, { "g~x|pts|9.5|o": [0.5, 1] });
  const a = { k: { m: [0.5, 1], d: [0.5, 1], f: [0.4, 0] } };
  assert.ok(Math.abs(moved(["k"], a, { k: { m: [0.55, 1], d: [0.55, 1], c: [0.9, 1] } }) - 0.1) < 1e-9);
  assert.equal(moved(["k"], a, { k: { m: [0.55, 1], d: [0.55, 0] } }), null); // one book left that posts it the same way
});
function world() {
  const s = { t: T0, over: -110, under: -110, ml: -150, dead: new Set(), asked: [] };
  const odds = () => [["Player Points", { side: "Over", line: 24.5 }, s.over], ["Player Points", { side: "Under", line: 24.5 }, s.under], ["Moneyline", { name: "Denver Nuggets" }, s.ml], ["Moneyline", { name: "Los Angeles Lakers" }, -s.ml]].map(([market, selection, price]) => ({ market, selection, price: String(price), player: { name: "Luka Doncic" } }));
  const fetchImpl = async (u) => { const q = new URL(u).searchParams, b = q.get("sportsbook"); s.asked.push(b); if (s.dead.has(b)) return { ok: false, status: 500 };
    return { ok: true, json: async () => ({ events: q.get("league") === "nba" ? [{ date: START, live: s.t >= Date.parse(START), teams: { away: { name: "Los Angeles Lakers" }, home: { name: "Denver Nuggets" } }, odds: odds() }] : [] }) }; };
  return { s, L: new BookLines({ key: "secret", fetchImpl, now: () => s.t }) };
}
test("a move is measured from the first look after the bet to 30 minutes later", async () => {
  const { s, L } = world(); assert.equal(L.follow("a", s.t, [PTS, ML]), true); assert.equal(L.follow("no", s.t, [PTS, null]), false);
  assert.deepEqual(await L.tick(), []); s.t += 20 * 60e3; s.over = -300; assert.deepEqual(await L.tick(), []);
  s.t += 11 * 60e3; s.over = -130; s.under = 100; const [m] = await L.tick(); assert.equal(m.id, "a"); assert.ok(Math.abs(m.d - (130 / 230) / (130 / 230 + 0.5) / 0.5 + 1) < 1e-3); assert.equal(L.bets.size, 0);
  const n = s.asked.length; await L.tick(); assert.equal(s.asked.length, n); // nothing to follow, nothing asked
});
test("tip-off freezes the price, a restart keeps going, and a live bet is left out", async () => {
  const { s, L } = world(); s.t = Date.parse(START) - 10 * 60e3; L.follow("a", s.t, [PTS]); await L.tick(); s.t += 5 * 60e3; s.over = -130; s.under = 100; await L.tick();
  const N = new BookLines({ key: "secret", fetchImpl: L.fetchImpl, now: () => s.t }); N.restore(L.dump());
  s.t += 26 * 60e3; s.over = -900; N.follow("live", s.t, [PTS]); const got = await N.tick(); assert.equal(got.length, 1); assert.ok(got[0].d > 0.04 && got[0].d < 0.07);
  s.t += 11 * 60e3; assert.deepEqual(await N.tick(), []); assert.equal(N.bets.size, 0);
});
test("one book failing keeps its last price; all of them failing measures nothing and never shows the key", async () => {
  const { s, L } = world(); L.follow("a", s.t, [PTS]); await L.tick(); s.t += 31 * 60e3; s.dead = new Set(["fanatics", "betmgm", "betrivers", "caesars", "draftkings", "fanduel", "thescore", "hard-rock"]);
  await assert.rejects(L.tick(), (e) => !e.message.includes("secret")); assert.equal(L.bets.size, 1); s.dead = new Set(["fanatics"]); assert.deepEqual(await L.tick(), [{ id: "a", d: 0 }]);
  assert.deepEqual(await new BookLines({ key: "" }).tick(), []);
});
