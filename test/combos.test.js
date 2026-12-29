import { test } from "node:test";
import assert from "node:assert/strict";
import { slipOf, Tracker, matchRfq, rate, view, leagueOf, legValue, KEYS } from "../lib/combos.js";

const FA = "a".repeat(64), FB = "b".repeat(64), A = FA.slice(0, 16), B = FB.slice(0, 16), HID = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", K = "KXMVECROSSCATEGORY-S1-X";
const leg = (t, side = "yes", ev = "KXNFLTD-26DEC28NYGDET") => ({ market_ticker: t, event_ticker: ev, side });
const stub = () => ({ on: true, ok: 1, done: 0, d: 0, bets: new Map(), follow(id) { this.bets.set(id, 1); }, async tick() { const out = [...this.bets.keys()].map((id) => ({ id, d: this.d })); this.bets.clear(); return out; }, dump: () => "{}", restore() {} }); // the sportsbooks' side, tested in booklines.test.js
function setup(over = {}) {
  const T = { t: 1_800_000_000_000 }, db = {}, px = { L1: [0.44, 0.46], L2: [0.89, 0.91] }, res = {}, combo = { [K]: [leg("L1"), leg("L2", "no")] };
  const store = async (cmds) => cmds.map(([c, k, ...a]) => c === "HMGET" ? a.map((f) => db[k]?.[f] ?? null) : c === "HSET" ? (() => { db[k] ||= {}; for (let i = 0; i < a.length; i += 2) db[k][a[i]] = a[i + 1]; })() : c === "DEL" ? delete db[k] : c === "GET" ? db[k] ?? null : c === "SET" ? (db[k] = a[0], "OK") : c === "RPUSH" ? (db[k] ||= []).push(...a) : c === "LRANGE" ? db[k] || [] : "OK");
  const get = async (p) => { if (p.startsWith("/communications")) return { rfqs: over.rfqs || [] };
    return { markets: new URLSearchParams(p.split("?")[1]).get("tickers").split(",").map((t) => combo[t] ? { ticker: t, mve_selected_legs: combo[t], result: res[t] || "" } : { ticker: t, yes_sub_title: t + " name", yes_bid_dollars: String(px[t][0]), yes_ask_dollars: String(px[t][1]), result: res[t] || "" }) }; };
  return { T, db, px, res, combo, store, tr: new Tracker({ get, store, lines: stub(), show: 0, now: () => T.t, log() {}, ...over.opts }) };
}
const trade = (count, price, x = {}) => ({ trade_id: "x" + Math.random(), market_ticker: K, count_fp: String(count), yes_price_dollars: String(price), taker_outcome_side: "yes", ...x });

test("a bet filled in pieces is one bet, matched to its bettor, then followed to the end", async () => {
  const s = setup(), { tr, T } = s;
  tr.onRfqClosed({ market_ticker: K, creator_id: FA, contracts_fp: "10000.00" });
  tr.onTrade(trade(6000, 0.04)); T.t += 500; tr.onTrade(trade(4000, 0.04)); tr.onTrade(trade(9999, 0.04, { taker_outcome_side: "no" }));
  tr.sweep(); assert.equal(tr.queue.length, 0); T.t += 3000; tr.sweep(); assert.equal(tr.queue.length, 1);
  await tr.lookUp(); await tr.saveBets();
  const b = JSON.parse(s.db[KEYS.bets][0]);
  assert.deepEqual([b.who, b.c, b.p, b.lg, b.legs[1].n], [A, 10000, 0.04, "nfl", "No: L2 name"]);
  assert.ok(Math.abs(b.v - 0.45 * 0.1) < 1e-9);
  T.t += 31 * 60_000; s.px.L1 = [0.9, 0.92]; tr.lines.d = 0.2; await tr.checkMoves(); // Kalshi's own price is ignored
  assert.equal(tr.marks[b.id].f, 0.2); assert.equal(tr.who[A].fm, 1);
  T.t += 3600_000; s.res[K] = "yes"; assert.equal(await tr.settle(), 1); await tr.saveState();
  assert.ok(Math.abs(tr.who[A].pnl - 9600) < 0.01);
  const v = view([s.db[KEYS.bets], s.db[KEYS.state], s.db[KEYS.beat]], T.t);
  assert.deepEqual([v.recorder.on, v.bets[0].who, v.bets[0].won, v.bets[0].cost, v.bets[0].move], [true, "AAAAAA", 1, 400, 0.2]);
  const again = new Tracker({ get: null, store: s.store, now: () => T.t, log() {} }); await again.load(); // after a restart, nothing is counted twice
  assert.equal(again.open.size, 0); assert.equal(again.who[A].n, 1);
});
test("small bets, other sports and hidden bettors", async () => {
  const s = setup(), { tr, T } = s;
  tr.onTrade(trade(100, 0.5)); T.t += 4000; tr.sweep(); assert.equal(tr.queue.length, 0);
  s.combo[K] = [leg("L1"), leg("L2", "yes", "KXATPMATCH-1")]; tr.onTrade(trade(1000, 0.5)); T.t += 4000; tr.sweep(); await tr.lookUp(); assert.equal(tr.fresh.length, 0);
  s.combo[K] = [leg("L1")]; tr.onRfqClosed({ market_ticker: K, creator_id: HID, contracts_fp: "1000" }); tr.onTrade(trade(1000, 0.5)); T.t += 4000; tr.sweep(); await tr.lookUp();
  assert.equal(tr.fresh.length, 1); assert.equal(tr.fresh[0].who, undefined);
});
test("a hidden bettor is found from the filled request, and a failed lookup is tried again", async () => {
  const s = setup(); const rfqs = [{ creator_id: FB, contracts_fp: "1000", updated_ts: new Date(s.T.t).toISOString() }], s2 = setup({ rfqs }), { tr, T } = s2, real = tr.get;
  tr.onTrade(trade(1000, 0.5)); T.t += 4000; tr.sweep();
  tr.get = async () => { throw new Error("HTTP 500"); }; await assert.rejects(tr.lookUp()); assert.equal(tr.queue.length, 1);
  tr.get = real; await tr.lookUp(); assert.equal(tr.fresh[0].who, B);
});
test("matching: size decides, and a tie between two people is left blank", () => {
  const f = { t: 1000, count: 1000, price: 0.5 };
  assert.equal(matchRfq([{ who: FA, contracts: 1000, t: 1000 }, { who: FB, contracts: 300, t: 1000 }], f), FA);
  assert.equal(matchRfq([{ who: FA, contracts: 1000, t: 1000 }, { who: FB, contracts: 1000, t: 1000 }], f), null);
  assert.equal(matchRfq([{ who: FA, cost: "500", contracts: "0.00", t: 1000 }], f), FA);
  assert.equal(matchRfq([{ who: FA, contracts: 1000, t: 99_000 }], f), null);
});
test("sharp needs a steady edge over enough bets", () => {
  const w = (ds) => ({ n: ds.length, risk: 1, done: 0, pnl: 0, settled: 0, wins: 0, fm: ds.length, fs: ds.reduce((a, b) => a + b, 0), fss: ds.reduce((a, b) => a + b * b, 0) });
  assert.equal(rate(w(Array.from({ length: 12 }, (_, i) => 0.05 + (i % 2) * 0.04))).sharp, true);
  assert.equal(rate(w([0.5, 0.4, 0.6])).sharp, false);
  assert.equal(rate(w([3, ...Array(14).fill(-0.1)])).sharp, false);
  assert.equal(leagueOf([leg("a"), leg("b", "yes", "KXNBAPTS-1")]), "mixed"); assert.equal(leagueOf([]), null);
  assert.equal(legValue({ yes_bid_dollars: "0.1", yes_ask_dollars: "0.6" }, "yes"), null); assert.equal(legValue({ result: "no" }, "no"), 1);
});
test("NBA player combos can be priced by the Parlay Builder, others can't", async () => {
  const { parseSlip } = await import("../lib/builder.js"), L = (s, n, name = "Keyonte George") => ({ t: `KXNBA${s}-26DEC26INDUTA-UTAKGEORGE3-${n}`, s: "yes", n: `${name}: ${n}+` });
  const s = slipOf([L("3PT", 1), L("AST", 8), L("PTS", 8), L("PTS", 10)]);
  assert.equal(s, "2026-12-26|IND|UTA|keyonte george|threes|1;2026-12-26|IND|UTA|keyonte george|ast|8;2026-12-26|IND|UTA|keyonte george|pts|10");
  assert.equal(parseSlip(s).length, 3);
  assert.equal(slipOf([L("AST", 8)]), null); assert.equal(slipOf([L("AST", 8), { ...L("PTS", 10), s: "no" }]), null);
  assert.equal(slipOf([L("AST", 8), { t: "KXNFLTD-26DEC28NYGDET-DETJWILLIAMS9-1", s: "yes", n: "Jameson Williams: 1+" }]), null);
});
test("legs name the stat and are grouped by player", async () => {
  const { showLegs } = await import("../lib/combos.js"), l = (t, n, s = "yes") => ({ t: `KX${t}-26DEC26A-B-1`, n: (s === "no" ? "No: " : "") + n, s });
  assert.deepEqual(showLegs([l("NBAAST", "Nikola Vučević: 6+"), l("NBAGAME", "Detroit"), l("NBAPTS", "Nikola Vučević: 20+"), l("NFLTD", "Jordan Mason: 1+"), l("NFLRSHYDS", "Kirk Cousins: 24+", "no"), l("NBA2D", "Cooper Flagg"), l("NFLSPREAD", "Minnesota wins by over 14.5 points", "no"), l("NFLODD", "Bo Nix: 3+")]).map((g) => g.text || `${g.key} | ${g.parts.join(", ")}`),
    ["nikola vucevic | 6+ assists, 20+ points", "Detroit", "jordan mason | TD", "kirk cousins | under 24 rush yards", "cooper flagg | double-double", "No: Minnesota wins by over 14.5 points", "bo nix | 3+ (ODD)"]);
});
test("team legs: plain words, the right logos, halves and injury protection", async () => {
  const { showLegs } = await import("../lib/combos.js"), W = "26DEC26WASMIN", l = (t, n, s = "yes") => ({ t, n: (s === "no" ? "No: " : "") + n, s });
  const f = (...x) => { const [g] = showLegs([l(...x)]); return [g.text, (g.teams || []).join("+"), g.sub]; };
  assert.deepEqual(f(`KXNFLGAME-${W}-MIN`, "Minnesota"), ["Vikings to win", "MIN", "WAS @ MIN"]);
  assert.deepEqual(f(`KXNFLTOTAL-${W}-45`, "Over 44.5 points", "no"), ["Under 44.5 points", "WAS+MIN", "WAS @ MIN"]);
  assert.deepEqual(f(`KXNFL1HTOTAL-${W}-22`, "Over 21.5 points"), ["Over 21.5 points, 1st half", "WAS+MIN", "WAS @ MIN"]);
  assert.deepEqual(f(`KXNFLSPREAD-${W}-MIN15`, "Minnesota wins by over 14.5 points", "no"), ["Commanders +14.5", "WAS", "WAS @ MIN"]);
  assert.deepEqual(f(`KXNFLSPREAD-${W}-MIN3`, "Minnesota wins by over 2.5 points"), ["Vikings -2.5", "MIN", "WAS @ MIN"]);
  assert.deepEqual(f("KXNBATEAMTOTAL-26DEC26DETCHI-CHI124", "Chicago over 123.5 points", "no"), ["Bulls under 123.5 points", "CHI", "DET @ CHI"]);
  assert.deepEqual(f(`KXNFL1Q-${W}-WAS`, "Washington"), ["Commanders to win, 1st quarter", "WAS", "WAS @ MIN"]);
  const [p] = showLegs([l("KXNBAPTSPROT-26DEC26PHXDAL-DALCFLAGG32-20", "Cooper Flagg: 20+")]); assert.deepEqual([p.parts, p.prot], [["20+ points"], 1]);
  assert.match(slipOf([l("KXNBAPTSPROT-26DEC26PHXDAL-DALCFLAGG32-20", "Cooper Flagg: 20+"), l("KXNBAASTPROT-26DEC26PHXDAL-DALCFLAGG32-6", "Cooper Flagg: 6+")]), /pts\|20;.*ast\|6$/);
});
test("smaller bets count for the bettor but stay off the page, and a partial payout is counted right", async () => {
  const s = setup({ opts: { show: 500 } }), { tr, T } = s, get = tr.get;
  tr.onRfqClosed({ market_ticker: K, creator_id: FA, contracts_fp: "1000" }); tr.onTrade(trade(1000, 0.4)); T.t += 4000; tr.sweep(); await tr.lookUp();
  assert.deepEqual([tr.fresh.length, tr.who[A].n, tr.open.size], [0, 1, 1]);
  T.t += 2 * 3600_000; tr.get = async (p) => { const d = await get(p); for (const m of d.markets) if (m.ticker === K) Object.assign(m, { result: "scalar", settlement_value_dollars: "0.7" }); return d; };
  await tr.settle(); assert.ok(Math.abs(tr.who[A].pnl - 300) < 0.01); assert.equal(tr.who[A].wins, 1); assert.deepEqual(tr.marks, {});
});
test("every bettor keeps a permanent record that survives restarts, repeats and being forgotten", async () => {
  const { people, mergeRecord } = await import("../lib/combos.js"), s = setup({ opts: { show: 500 } }), { tr, T } = s, buy = async (t) => { t.onRfqClosed({ market_ticker: K, creator_id: FA, contracts_fp: "1000" }); t.onTrade(trade(1000, 0.4)); T.t += 4000; t.sweep(); await t.lookUp(); };
  await buy(tr); await tr.savePeople(); T.t += 31 * 60_000; await tr.checkMoves(); await tr.savePeople();
  tr.who = {}; await buy(tr); await tr.savePeople(); // pushed out of the short list, then back
  assert.deepEqual([tr.who[A].n, tr.who[A].fm], [2, 1]);
  const page = () => people([A], [s.db[KEYS.hist][A]], [], null)[0];
  assert.deepEqual([page().n, page().bets.length, page().bets[1].move, page().id], [2, 2, 0, "AAAAAA"]);
  await tr.carryOut(); const next = new Tracker({ get: tr.get, store: s.store, show: 500, now: () => T.t, log() {} }); await next.load(); assert.equal(await next.carryIn(), 2);
  T.t += 3 * 3600_000; s.res[K] = "no"; await next.settle(); await next.savePeople(); await tr.settle(); await tr.savePeople(); // both copies saw it end
  assert.deepEqual([page().settled, page().pnl, page().bets[0].won], [2, -800, 0]);
  const bad = tr.store; tr.tell(A, { k: "end", id: "z", r: 1, cost: 1, back: 2 }); tr.store = async () => { throw new Error("down"); }; await assert.rejects(tr.savePeople()); assert.equal(tr.news.get(A).length, 1); tr.store = bad;
  const old = { id: "o", t: 1, k: K, lg: "nfl", c: 1000, p: 0.4, who: FB, legs: [] }; // recorded before records were kept
  assert.equal(people([B], [null], [JSON.stringify(old)], JSON.stringify({ who: { [FB]: { ...tr.who[A] } }, marks: { o: { d: 0.5, f: 0.1 } } }))[0].bets[0].move, 0.1);
});
test("bettor list: the most profitable are kept even when they aren't among the sharpest", async () => {
  const { topBettors } = await import("../lib/combos.js"), P = (key, x) => ({ key, n: 5, risk: 1000, pnl: 0, settled: 5, wins: 2, roi: 0, moves: 20, z: 1, sharp: false, ...x });
  const all = [...Array.from({ length: 700 }, (_, i) => P("m" + i, { z: 3 - i / 1000, risk: 9000 - i })), P("rich", { moves: 0, z: null, pnl: 50000, roi: 2 }), P("once", { n: 1, pnl: 90000 })], got = topBettors(all);
  assert.ok(got.some((p) => p.key === "rich")); assert.ok(!got.some((p) => p.key === "once")); assert.equal(got[0].key, "m0"); assert.ok(got.length < 700);
});
