// Middles: Over a low line at one place and Under a higher line at another. One side always wins, and results in between win both.
// Books rarely post a chance for "exactly 4", so it's estimated from the stat's usual spread around the average the odds imply.
const SPREAD = { pts: 2, reb: 1.3, ast: 1.3, threes: 1.2, stl: 1.1, blk: 1.2, sb: 1.2, pr: 2, pa: 2.1, ra: 1.5, pra: 2.1, rec: 1.3, rush_att: 2, pass_tds: 1.05, tds: 1.05, ints: 1.05, cmp: 2, att: 2, rec_yds: 15, rush_yds: 13, pass_yds: 19, rry: 15 }; // variance as a multiple of the average
const GAME_SD = { nba: { margin: 13, total: 18 }, nfl: { margin: 13, total: 13 } };
const YARDS = new Set(["rec_yds", "rush_yds", "pass_yds", "rry"]);
/** Chance a standard normal is above z. */
function above(z) { const t = 1 / (1 + 0.2316419 * Math.abs(z)), q = 0.3989423 * Math.exp((-z * z) / 2) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429)))); return z >= 0 ? q : 1 - q; }
/** Chance of finishing over `line` with `mean` more expected. */
export function overChance(stat, mean, line) {
  const d = SPREAD[stat]; if (!d) return null;
  if (line < 0) return 1;
  if (YARDS.has(stat)) return above((Math.floor(line) + 0.5 - mean) / Math.sqrt(d * mean));
  const r = mean / (d - 1); let p = d ** -r, sum = p;
  for (let k = 0; k < Math.floor(line); k++) { p *= ((k + r) / (k + 1)) * ((d - 1) / d); sum += p; }
  return Math.max(0, 1 - sum);
}
/** Given the chance of going over one line, a function for the chance of going over any other. `has`: what the player already has. */
export function curve(stat, p, line, has = 0) {
  if (!SPREAD[stat] || !(p > 0.02 && p < 0.98)) return null;
  const at = line - (has || 0), rough = (x) => YARDS.has(stat) && x < 5; if (at < 0 || rough(at)) return null; // many players finish with no yards at all, which this shape misses
  let lo = 0.01, hi = 700; for (let i = 0; i < 36; i++) { const m = (lo + hi) / 2; if (overChance(stat, m, at) < p) lo = m; else hi = m; }
  return (l) => (rough(l - (has || 0)) ? null : overChance(stat, lo, l - (has || 0)));
}
/** The same for a whole game's margin or total before it starts. */
export function gameCurve(league, stat, p, line) {
  const sd = GAME_SD[league]?.[stat]; if (!sd || !(p > 0.02 && p < 0.98)) return null;
  let lo = -8, hi = 8; for (let i = 0; i < 40; i++) { const z = (lo + hi) / 2; if (above(z) > p) lo = z; else hi = z; }
  return (l) => above(lo + (l - line) / sd);
}
export const MAX_COST = 1.15; // a middle that loses more than about 13% when it misses isn't worth showing
/** How far apart two lines can be. Wider than this is two separate bets, not a middle. */
export const maxGap = (stat) => (YARDS.has(stat) ? 15 : ["pts", "pr", "pa", "pra", "att", "cmp"].includes(stat) ? 4 : ["margin", "total"].includes(stat) ? 7 : 2);
/** Chances of going over each line: the books' own no-vig odds where a line is posted both ways, otherwise estimated from the nearest line that is.
 *  pairs: [{ line, p }]. shape(p, line) gives a curve through one point. */
export function chances(pairs, shape) {
  const at = {}; for (const x of pairs) if (x.p > 0.02 && x.p < 0.98) (at[x.line] ||= []).push(x.p);
  const known = Object.entries(at).map(([l, ps]) => { ps.sort((a, b) => a - b); return { line: +l, p: (ps[(ps.length - 1) >> 1] + ps[ps.length >> 1]) / 2 }; }), curves = {};
  if (!known.length) return null;
  return (l) => { const k = known.reduce((a, b) => (Math.abs(b.line - l) < Math.abs(a.line - l) ? b : a)); if (k.line === l) return k.p; const f = (curves[k.line] ??= shape(k.p, k.line) || (() => null)); return f(l); };
}
/** Best other side for a bet at `line`: opps = [{ b, l, o, c, k }] with l on the far side. hit = chance both win, roi = result when only one does. */
export function bestMiddles(stat, side, line, cost, opps, over, n = 1) {
  const mine = over?.(line); if (mine == null) return [];
  return opps.filter((x) => (side === "over" ? x.l > line : x.l < line) && Math.abs(x.l - line) <= maxGap(stat)).map((x) => ({ ...x, far: over(x.l) })).filter((x) => x.far != null).map(({ far, ...x }) => ({ ...x, hit: Math.max(0, side === "over" ? mine - far : far - mine), roi: 1 / (cost + x.c) - 1 }))
    .filter((x) => cost + x.c < MAX_COST && (1 + x.hit) * (1 + x.roi) > 1).sort((a, b) => (1 + b.hit) * (1 + b.roi) - (1 + a.hit) * (1 + a.roi))
    .filter((x, i, a) => a.findIndex((y) => y.b === x.b) === i).slice(0, n).map((x) => ({ b: x.b, l: x.l, o: x.o, hit: +x.hit.toFixed(3), roi: +x.roi.toFixed(4), k: x.k || null }));
}
