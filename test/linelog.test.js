import test from "node:test";
import assert from "node:assert/strict";
import { lineSnapshot, logLines, readLines, resetLines } from "../lib/linelog.js";
import { propHistory } from "../lib/history.js";
import { cleanId } from "../lib/screen.js";

const g = "2026-12-24|HOU|PHI", of = (v, side, odds, x = {}) => ({ g, who: "tank bigsby", stat: "rec_yds", line: 9.5, v, side, odds, cost: 0.5, ...x }), starts = { [g]: 1000 };
test("lines at three or more places are saved, only changes after that, and read back", async () => {
  resetLines(); const db = {}, run = async (c, k, ...a) => (c === "SET" ? (db[k] ? null : ((db[k] = a[0]), "OK")) : c === "MGET" ? [k, ...a].map((x) => db[x] ?? null) : db[k]);
  const many = async (cmds) => { for (const [c, k, v] of cmds) if (c === "RPUSH") (db[k] ||= []).push(v); else if (c === "SET") db[k] = v; };
  const go = (offers, now) => { delete db["fs:line:lock:nfl|true"]; return logLines("nfl", true, offers, starts, { now, run, many, on: true }); };
  const a = [of("fanatics", "o", 300), of("kalshi", "u", -200), of("draftkings", "o", 250), of("novig", "o", 260, { line: 14.5 })];
  assert.equal(await go(a, 1e6), 1); assert.equal(await go(a, 1e6 + 1000), 0); assert.equal(await go([of("fanatics", "o", 350), a[1], a[2]], 2e6), 1);
  assert.deepEqual(await readLines(`${g}|tank bigsby|rec_yds|9.5|o`, { run, on: true }), { fanatics: [[1e6, 300], [2e6, 350]], draftkings: [[1e6, 250]] });
  assert.equal(db["fs:line:" + g].length, 2); assert.ok(!db["fs:line:" + g][0].includes("14.5")); assert.ok(!db["fs:line:" + g][1].includes("250"));
});
test("games days away aren't saved", () => assert.deepEqual(lineSnapshot(["fanatics", "novig", "kalshi"].map((v) => of(v, "o", 100)), { now: 0, starts: { [g]: 5 * 864e5 } }), {}));
test("any tab's spelling finds the bet, and Smart Money's saved prices are merged in", async () => {
  assert.equal(cleanId("nfl", "2026-12-25|LA|JAX|Tank Bigsby Jr.|rec_yds|9.5|o"), "2026-12-25|LAR|JAC|tank bigsby|rec_yds|9.5|o"); assert.equal(cleanId("nfl", "2026-12-25|LA|JAX|@JAX|tt"), "2026-12-25|LAR|JAC|@JAC|tt");
  const now = 1e9, d = await propHistory({ bet: "2026-12-25|OKC|MIN|a b|pts|24.5|o" }, { now, lines: async () => ({ fanatics: [[now - 5000, 110]] }), read: async (id) => (assert.equal(id, "2026-12-25|OKC|MIN|a b|pts|25|over"), { fanatics: [[now - 9000, 100]] }) });
  assert.deepEqual(d.books.fanatics, [[now - 9000, 100], [now - 5000, 110]]);
});
