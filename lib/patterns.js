// What the recorded Kalshi combos have in common: how their legs are linked, and whether that kind of combo wins more than its price says.
import { ALL_SERIES } from "./kalshi.js";
import { normName } from "./model.js";

const NBA_STAT = Object.fromEntries(Object.entries(ALL_SERIES).map(([s, k]) => [k.replace("KXNBA", ""), s])); // "PTS" -> "pts"
const NAME = { pts: "points", reb: "rebounds", ast: "assists", ra: "reb+ast", pr: "pts+reb", pa: "pts+ast", pra: "PRA", threes: "threes", stl: "steals", blk: "blocks", dd: "double-double", td: "triple-double",
  RECYDS: "rec yards", REC: "catches", RSHYDS: "rush yards", RSHATT: "carries", PASSYDS: "pass yards", PASSTDS: "pass TDs", PASSCOMP: "completions", PASSATT: "pass attempts", PASSINT: "INTs", RRYDS: "rush+rec yards", PASSYDSPRECISE: "exact pass yards", TD: "touchdown" };
const ORDER = Object.keys(NAME), PARTS = { ra: ["reb", "ast"], pr: ["pts", "reb"], pa: ["pts", "ast"], pra: ["pts", "reb", "ast", "ra", "pr", "pa"], dd: ["pts", "reb", "ast"], td: ["pts", "reb", "ast", "ra", "pr", "pa", "pra", "dd"], RECYDS: ["REC"], RRYDS: ["RSHYDS", "RECYDS", "RSHATT", "REC"], RSHYDS: ["RSHATT"], PASSYDS: ["PASSCOMP", "PASSATT"] };

/** One leg: { lg, game, who (null for a team or game bet), stat, no }. */
export function readLeg(l) {
  const [, LG = "", all = ""] = /^KX(NBA|NFL)([A-Z0-9]*)/.exec(String(l.t)) || [], base = all.replace(/PROT$/, ""), per = /^(1H|2H|[1-4]Q)/.exec(base)?.[1] || "", kind = base.slice(per.length), lg = LG.toLowerCase();
  const raw = String(l.n).replace(/^No: /, ""), m = /^(.+?):\s*(\d+)\+$/.exec(raw), special = { "2D": "dd", "3D": "td" }[kind], who = m || special ? normName((m ? m[1] : raw.split(":")[0]).trim()) : null;
  return { lg, game: `${lg}|${String(l.t).split("-")[1]}`, who, stat: who ? special || (lg === "nba" ? NBA_STAT[kind] || kind : kind) : /^(GAME|WINNER|)$/.test(kind) ? "win" : /SPREAD/.test(kind) ? "spread" : /TOTAL/.test(kind) ? "total" : "team", per, no: l.s === "no" };
}
const say = (s) => NAME[s] || s.toLowerCase();
/** { family, name } in plain words. */
export function pattern(legs) {
  const xs = legs.map(readLeg), games = new Set(xs.map((x) => x.game)), props = xs.filter((x) => x.who), who = new Set(props.map((x) => x.who)), stats = [...new Set(props.map((x) => x.stat))].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)), teams = xs.length - props.length;
  const under = xs.every((x) => x.no), over = xs.every((x) => !x.no), side = under ? "unders" : over ? "overs" : "overs and unders";
  if (who.size === 1 && !teams && xs.length > 1) {
    if (stats.length === 1) return { family: "One player", name: `One player, two lines on ${say(stats[0])}` };
    const nested = over && stats.some((s) => PARTS[s]?.some((p) => stats.includes(p))); // 10+ points and 25+ PRA: one helps the other directly
    return { family: nested ? "One player, overlapping stats" : "One player, separate stats", name: `${stats.map(say).join(" + ")}${over ? "" : ` (${side})`}` };
  }
  const by = {}; for (const x of props) (by[x.who] ||= new Set()).add(x.stat); const stacked = Object.values(by).filter((s) => s.size > 1).length;
  if (games.size === 1) {
    if (!props.length) return { family: "One game", name: "Team bets only (winner, spread, total)" };
    if (teams) return { family: "One game", name: `Player props with the ${xs.some((x) => x.stat === "win" || x.stat === "spread") ? "winner or spread" : "total"}` };
    return { family: "One game", name: `${who.size}${who.size > 3 ? "" : ""} players${stacked ? ", at least one with stacked stats" : `, ${stats.length === 1 ? `all ${say(stats[0])}` : "mixed props"}`} (${side})`.replace(/^([4-9]|\d\d) players/, "4+ players") };
  }
  if (!props.length) return { family: "Several games", name: xs.every((x) => x.stat === "win") ? "All winners" : "Team bets only" };
  if (stats.length === 1 && !teams) return { family: "Several games", name: `All ${say(stats[0])} ${side}` };
  if (stacked && stacked === who.size && !teams) return { family: "Several games", name: `Every player stacked (${side})` };
  return { family: "Several games", name: teams ? "Props mixed with team bets" : stacked ? "Mixed props, some stacked" : `Mixed props (${side})` };
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; }, r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
/** Totals for one kind of combo. A combo bought many times settles once, so hits are counted per combo, not per bet. */
export function sumUp(list) {
  const once = new Map(); for (const b of list) { const o = once.get(b.k) || { cost: 0, c: 0, r: null, v: null, legs: b.legs.length }; o.cost += b.c * b.p; o.c += b.c; if (b.r != null) o.r = b.r; once.set(b.k, o); }
  const done = [...once.values()].filter((o) => o.r != null), px = (o) => o.cost / o.c, exp = done.reduce((s, o) => s + px(o), 0), won = done.reduce((s, o) => s + o.r, 0), vr = done.reduce((s, o) => s + px(o) * (1 - px(o)), 0);
  const paid = list.filter((b) => b.r != null), cost = paid.reduce((s, b) => s + b.c * b.p, 0), back = paid.reduce((s, b) => s + b.c * b.r, 0), mv = list.filter((b) => b.d != null && !b.again);
  return { bets: list.length, combos: once.size, bettors: new Set(list.map((b) => b.who).filter(Boolean)).size, staked: Math.round(list.reduce((s, b) => s + b.c * b.p, 0)), settled: done.length, won: +won.toFixed(1), expected: +exp.toFixed(1), z: vr > 0 ? +((won - exp) / Math.sqrt(vr)).toFixed(2) : null,
    flat: done.length ? r3(done.reduce((s, o) => s + o.r / px(o) - 1, 0) / done.length) : null, profit: Math.round(back - cost), roi: cost ? r3(back / cost - 1) : null, move: mv.length ? r3(median(mv.map((b) => b.d))) : null, moves: mv.length,
    price: r3(median(list.map((b) => b.p))), link: r3(median(list.filter((b) => b.v > 0).map((b) => b.p / b.v))) };
}
const LONG = () => ({ n: 0, won: 0, exp: 0, vr: 0, flat: 0, cost: 0, back: 0 });
/** Running results per kind of combo, kept long after the bets themselves are dropped. done: [{ lg, legs, cost, c, r }], one per combo. */
export function addResults(totals, done) {
  for (const o of done) { const p = pattern(o.legs), px = o.cost / o.c; for (const lg of ["all", o.lg]) for (const k of [p.family, `${p.family}|${p.name}`]) { const x = ((totals[lg] ||= {})[k] ||= LONG()); x.n++; x.won += o.r; x.exp += px; x.vr += px * (1 - px); x.flat += o.r / px - 1; x.cost += o.cost; x.back += o.c * o.r; } }
  return totals;
}
/** Settled bets -> one entry per combo. */
export function perCombo(bets) {
  const once = new Map(); for (const b of bets) { if (b.r == null) continue; const o = once.get(b.k) || { lg: b.lg, legs: b.legs, cost: 0, c: 0, r: b.r }; o.cost += b.c * b.p; o.c += b.c; once.set(b.k, o); }
  return [...once.values()];
}
const longRun = (x) => (x ? { settled: x.n, won: +x.won.toFixed(1), expected: +x.exp.toFixed(1), z: x.vr > 0 ? +((x.won - x.exp) / Math.sqrt(x.vr)).toFixed(2) : null, flat: r3(x.flat / x.n), profit: Math.round(x.back - x.cost), roi: x.cost ? r3(x.back / x.cost - 1) : null } : {});
/** [{ family, ...totals, kinds: [{ name, ...totals, id }] }], biggest first. bets: { ...recorded bet, d, r }. */
export function patterns(bets, { least = 3, long = {} } = {}) {
  const fam = {}; for (const b of bets) { const p = pattern(b.legs); ((fam[p.family] ||= {})[p.name] ||= []).push(b); }
  return Object.entries(fam).map(([family, kinds]) => ({ family, ...sumUp(Object.values(kinds).flat()), ...longRun(long[family]), kinds: Object.entries(kinds).map(([name, l]) => ({ name, ...sumUp(l), ...longRun(long[`${family}|${name}`]) })).filter((k) => k.combos >= least).sort((a, b) => b.combos - a.combos).slice(0, 25) })).sort((a, b) => b.combos - a.combos);
}
