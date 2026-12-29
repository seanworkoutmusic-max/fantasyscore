import test from "node:test"; import assert from "node:assert/strict"; import { pattern, sumUp, patterns } from "../lib/patterns.js";
const L = (s, n, side = "yes", g = "26DEC29CHIATL") => ({ t: `KXNBA${s}-${g}-X`, s: side, n: (side === "no" ? "No: " : "") + n });
test("combos are named by how their legs are linked", () => {
  const n = (...ls) => { const p = pattern(ls); return [p.family, p.name]; };
  assert.deepEqual(n(L("REB", "Al B: 6+"), L("PRA", "Al B: 25+"), L("PTS", "Al B: 10+")), ["One player, overlapping stats", "points + rebounds + PRA"]);
  assert.deepEqual(n(L("REB", "Al B: 6+"), L("AST", "Al B: 5+")), ["One player, separate stats", "rebounds + assists"]);
  assert.deepEqual(n(L("REB", "Al B: 6+"), L("PRA", "Al B: 25+", "no")), ["One player, separate stats", "rebounds + PRA (overs and unders)"]);
  assert.deepEqual(n(L("3PT", "Al B: 2+", "no"), L("3PT", "Cy D: 3+", "no", "26DEC29MIADAL")), ["Several games", "All threes unders"]);
  assert.equal(n(L("PTS", "Al B: 10+"), L("GAME", "Chicago"))[1], "Player props with the winner or spread");
  assert.deepEqual(n(L("GAME", "Chicago"), L("GAME", "Miami", "yes", "26DEC29MIADAL")), ["Several games", "All winners"]);
  assert.equal(n(L("PTS", "Al B: 10+"), L("PTS", "Cy D: 10+"))[1], "2 players, all points (overs)");
  assert.equal(n(...["A a", "B b", "C c", "D d", "E e"].map((x) => L("PTS", x + ": 10+")))[1], "4+ players, all points (overs)");
});
test("a combo bought twice counts once toward hits, but both stakes count", () => {
  const legs = [L("REB", "Al B: 6+"), L("PRA", "Al B: 25+")], b = (x) => ({ k: "K", c: 100, p: 0.4, v: 0.2, legs, who: "a", ...x }), s = sumUp([b({ r: 1, d: 0.1 }), b({ who: "b", r: 1 }), b({ k: "Z", r: 0 }), b({ k: "Y" })]);
  assert.deepEqual([s.bets, s.combos, s.bettors, s.staked, s.settled, s.won, s.expected, s.profit, s.link, s.flat], [4, 3, 2, 160, 2, 1, 0.8, 80, 2, 0.25]);
  assert.equal(patterns([b(), b({ k: "Z" }), b({ k: "Y" })])[0].kinds[0].name, "rebounds + PRA");
});
test("running totals keep counting after old bets are dropped", async () => {
  const { addResults, perCombo } = await import("../lib/patterns.js"), legs = [L("REB", "Al B: 6+"), L("PRA", "Al B: 25+")], b = (k, r) => ({ k, lg: "nba", c: 100, p: 0.5, legs, r });
  const t = addResults({}, perCombo([b("A", 1), b("A", 1), b("B", 0)])); addResults(t, perCombo([b("C", 1)]));
  const [f] = patterns([b("C", 1), b("D", null), b("E", null)], { long: t.all }); assert.deepEqual([f.settled, f.won, f.expected, f.combos, f.kinds[0].settled], [3, 2, 1.5, 3, 3]); assert.equal(t.nba["One player, overlapping stats"].n, 3);
});
