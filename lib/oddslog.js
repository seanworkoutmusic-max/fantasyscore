// Our own record of prop prices, in the same Redis as the tracker. One list per game: [ms, { "luka doncic|pts|35|o": { f: 100, m: -165 } }],
// holding only what changed since the last save from this server (0 = taken down), kept 30 hours.
import { redis, storeConfigured } from "./store.js";
import { toAm } from "./novig.js";

const CODE = { fanatics: "f", betmgm: "m", betrivers: "r", caesars: "c", draftkings: "d", fanduel: "u", thescore: "s", "hard-rock": "h", novig: "n", polymarket: "y" };
const NAME = Object.fromEntries(Object.entries(CODE).map(([k, v]) => [v, k]));
const EVERY = { true: 55_000, false: 4 * 60_000 }; // live, pregame
const KEEP = 30 * 3600;
const listKey = (gk) => "fs:odds:" + gk;
let prev = {}, saved = {};
export const resetLog = () => { prev = {}; saved = {}; };

/** props as findSmart builds them -> { gk: { "player|stat|n|o": { code: odds } } } */
export function snapshot(props) {
  const out = {};
  for (const p of props) {
    if (!Object.keys(p.ex).length) continue;
    for (const side of ["over", "under"]) {
      const v = {};
      for (const [b, o] of Object.entries(p.odds[side])) if (CODE[b]) v[CODE[b]] = o;
      for (const x of ["novig", "polymarket"]) { const bid = p.ex[x]?.[side === "over" ? "under" : "over"]; if (bid > 0.02 && bid < 0.98) v[CODE[x]] = toAm(1 - bid); }
      if (Object.keys(v).length) (out[p.gk] ||= {})[`${p.key}|${p.stat}|${p.n}|${side[0]}`] = v;
    }
  }
  return out;
}
/** What changed between two snapshots of one game. */
export function changes(before, after) {
  const out = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[k] || {}, b = after[k] || {}, d = {};
    for (const c of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[c] !== b[c]) d[c] = b[c] ?? 0;
    if (Object.keys(d).length) out[k] = d;
  }
  return out;
}
export async function logOdds(props, live, { now = Date.now(), run = redis, on = storeConfigured() } = {}) {
  if (!on || now - (saved[live] || 0) < EVERY[live]) return 0;
  saved[live] = now;
  const jobs = Object.entries(snapshot(props)).map(async ([gk, s]) => {
    const first = !prev[gk], d = changes(prev[gk] || {}, s);
    if (!Object.keys(d).length) return 0;
    await run("RPUSH", listKey(gk), JSON.stringify([now, d]));
    prev[gk] = s;
    if (first) await run("EXPIRE", listKey(gk), KEEP);
    return 1;
  });
  return (await Promise.allSettled(jobs)).filter((r) => r.value).length;
}
/** id: "2026-12-23|DEN|LAL|luka doncic|pts|35|over" -> { fanatics: [[ms, odds or null], ...] } */
export async function readOdds(id, { run = redis, on = storeConfigured() } = {}) {
  if (!on) return {};
  const [date, away, home, player, stat, n, side] = id.split("|"), want = `${player}|${stat}|${n}|${side[0]}`, out = {};
  for (const row of (await run("LRANGE", listKey(`${date}|${away}|${home}`), 0, -1)) || []) {
    if (!row.includes(JSON.stringify(want))) continue;
    try { const [t, d] = JSON.parse(row); for (const [c, o] of Object.entries(d[want] || {})) if (NAME[c]) (out[NAME[c]] ||= []).push([t, o || null]); } catch { /* skip a bad row */ }
  }
  return out;
}
