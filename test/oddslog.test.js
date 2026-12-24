import test from "node:test";
import assert from "node:assert/strict";
import { logOdds, readOdds, resetLog, changes } from "../lib/oddslog.js";

const prop = (f, m) => ({ gk: "2026-12-23|DEN|LAL", key: "luka doncic", stat: "pts", n: 35, odds: { over: { fanatics: f, ...(m ? { betmgm: m } : {}) }, under: {} }, ex: { novig: { under: 0.4 } } });
test("only changes are saved, and they read back as a price history", async () => {
  resetLog();
  const db = {}, cmds = [], run = async (c, k, ...a) => { cmds.push(c); if (c === "RPUSH") (db[k] ||= []).push(a[0]); if (c === "LRANGE") return db[k]; };
  const o = { run, on: true };
  assert.equal(await logOdds([prop(105, -110)], true, { ...o, now: 1e6 }), 1);
  assert.equal(await logOdds([prop(100, -110)], true, { ...o, now: 1e6 + 1000 }), 0); // too soon
  assert.equal(await logOdds([prop(105, -110)], true, { ...o, now: 1e6 + 60e3 }), 0); // nothing changed
  assert.equal(await logOdds([prop(100)], true, { ...o, now: 1e6 + 120e3 }), 1);
  assert.deepEqual(cmds, ["RPUSH", "EXPIRE", "RPUSH"]);
  assert.deepEqual(await readOdds("2026-12-23|DEN|LAL|luka doncic|pts|35|over", o), { fanatics: [[1e6, 105], [1e6 + 120e3, 100]], betmgm: [[1e6, -110], [1e6 + 120e3, null]], novig: [[1e6, -150]] });
  assert.deepEqual(await readOdds("2026-12-23|DEN|LAL|luka doncic|pts|30|over", o), {});
});
test("changes marks prices that were taken down", () => assert.deepEqual(changes({ a: { f: 1, m: 2 } }, { a: { f: 1 }, b: { f: 3 } }), { a: { m: 0 }, b: { f: 3 } }));
