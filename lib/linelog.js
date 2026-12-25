// Price history for every bet on the odds screen and arb finder, NBA and NFL. One list per game: [ms, { "luka doncic|pts|34.5|o": { f: 100, m: -165 } }],
// holding only what changed since the last save (0 = taken down). It grows whenever someone has one of those pages open.
import { redis, pipe, storeConfigured } from "./store.js";
import { changes } from "./oddslog.js";

const CODE = { fanatics: "f", betmgm: "m", betrivers: "r", caesars: "c", draftkings: "d", fanduel: "u", thescore: "s", "hard-rock": "h", novig: "n", kalshi: "k" }; // Polymarket's listed prices can be old, so they aren't kept
const NAME = Object.fromEntries(Object.entries(CODE).map(([k, v]) => [v, k]));
const EVERY = { true: 2 * 60_000, false: 10 * 60_000 }, KEEP = 36 * 3600, SOON = 36 * 3600_000, MIN_PLACES = 3; // a line only one or two places post is rarely looked up, and there are thousands
const listKey = (g) => "fs:line:" + g, lastKey = (g) => "fs:line:last:" + g;
let saved = {};
export const resetLines = () => { saved = {}; };
export const statOf = (o) => (o.stat === "margin" ? (o.ml ? "ml" : "spread") : o.stat);

export function lineSnapshot(offers, { live = false, now = Date.now(), starts = {} } = {}) {
  const lines = new Map(), out = {};
  for (const o of offers) {
    if (!CODE[o.v] || (!live && !(starts[o.g] < now + SOON))) continue;
    const k = `${o.g}~${o.who || (o.team ? "@" + o.team : "")}|${statOf(o)}|${o.line}`; let x = lines.get(k); if (!x) lines.set(k, (x = { v: new Set(), o: {}, u: {} }));
    x.v.add(o.v); const c = CODE[o.v], was = x[o.side][c]; if (was == null || o.cost < was.cost) x[o.side][c] = o;
  }
  for (const [k, x] of lines) {
    if (x.v.size < MIN_PLACES) continue;
    const [g, id] = k.split("~"); for (const s of ["o", "u"]) if (Object.keys(x[s]).length) (out[g] ||= {})[`${id}|${s}`] = Object.fromEntries(Object.entries(x[s]).map(([c, o]) => [c, o.odds]));
  }
  return out;
}
export async function logLines(league, live, offers, starts, { now = Date.now(), run = redis, many = pipe, on = storeConfigured() } = {}) {
  const id = `${league}|${live}`; if (!on || now - (saved[id] || 0) < EVERY[live]) return 0;
  saved[id] = now;
  // Several servers can be awake at once; the first one to ask does the saving.
  if (!(await run("SET", "fs:line:lock:" + id, "1", "NX", "PX", EVERY[live] - 5000))) return 0;
  const snap = lineSnapshot(offers, { live, now, starts }), games = Object.keys(snap); if (!games.length) return 0;
  const last = await run("MGET", ...games.map(lastKey)), cmds = [];
  games.forEach((g, i) => {
    let was = {}; try { was = JSON.parse(last[i]) || {}; } catch { /* start over */ }
    const d = changes(was, snap[g]); if (!Object.keys(d).length) return;
    cmds.push(["RPUSH", listKey(g), JSON.stringify([now, d])], ["EXPIRE", listKey(g), KEEP], ["SET", lastKey(g), JSON.stringify(snap[g]), "EX", KEEP]);
  });
  await many(cmds); return cmds.length / 3;
}
/** bet: "2026-12-24|HOU|PHI|tank bigsby|rec_yds|9.5|o" -> { fanatics: [[ms, odds or null], ...] } */
export async function readLines(bet, { run = redis, on = storeConfigured() } = {}) {
  if (!on) return {};
  const p = bet.split("|"), want = p.slice(3).join("|"), key = JSON.stringify(want), out = {};
  for (const row of (await run("LRANGE", listKey(p.slice(0, 3).join("|")), 0, -1)) || []) {
    if (!row.includes(key)) continue;
    try { const [t, d] = JSON.parse(row); for (const [c, o] of Object.entries(d[want] || {})) if (NAME[c]) (out[NAME[c]] ||= []).push([t, o || null]); } catch { /* skip a bad row */ }
  }
  return out;
}
