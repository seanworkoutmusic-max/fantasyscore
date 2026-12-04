// Turns sportsbook prop lines into an expected PrizePicks Fantasy Score (NFL and NBA).

// PrizePicks scoring. NFL: fumbles lost -1 and 2-pt conversions +2 are not projected.
export const NFL_SCORING = { receptions: 1, rec_yds: 0.1, rush_yds: 0.1, pass_yds: 0.04, pass_tds: 4, ints: -1, tds: 6 };
export const NBA_SCORING = { pts: 1, reb: 1.2, ast: 1.5, stl: 3, blk: 3, tov: -1 };
export const SCORING = { ...NFL_SCORING, ...NBA_SCORING }; // stat keys don't overlap

// OddsBlaze NFL market name -> [stat, model]
export const MARKETS = {
  "Player Receptions": ["receptions", "count"],
  "Player Receiving Yards": ["rec_yds", "yards"],
  "Player Rushing Yards": ["rush_yds", "yards"],
  "Player Passing Yards": ["pass_yds", "yards"],
  "Player Passing Touchdowns": ["pass_tds", "count"],
  "Player Interceptions Thrown": ["ints", "poisson"],
  "Player Touchdowns": ["tds", "anytime"],
};
export const NBA_MARKETS = {
  "Player Points": ["pts", "points"],
  "Player Rebounds": ["reb", "count"],
  "Player Assists": ["ast", "count"],
  "Player Steals": ["stl", "count"],
  "Player Blocks": ["blk", "count"],
  "Player Turnovers": ["tov", "count"],
};
export const LABELS = { receptions: "Rec", rec_yds: "Rec yds", rush_yds: "Rush yds", pass_yds: "Pass yds", pass_tds: "Pass TD", ints: "INT", tds: "Rush/Rec TD",
  pts: "Pts", reb: "Reb", ast: "Ast", stl: "Stl", blk: "Blk", tov: "TO" };

// Per-sport settings: OddsBlaze league + markets, PrizePicks league id, SportsGameOdds league, fantasy-score spread for hit %.
export const SPORTS = {
  nfl: { markets: MARKETS, ob: "nfl", ppLeague: 9, sgo: "NFL", cv: 0.45 },
  nba: { markets: NBA_MARKETS, ob: "nba", ppLeague: 7, sgo: "NBA", cv: 0.25 },
};

// Spread assumptions used to turn a line + fair over % into a mean. Tune these.
// Projections are medians: a stat projects to exactly the book line at even odds, and moves off it
// only as far as the devigged price leans (PrizePicks lines are medians too, so this keeps More/Less fair).
// YARDS_CV = how many yards one standard deviation is, as a share of the line.
export const YARDS_CV = { rec_yds: 0.45, rush_yds: 0.4, pass_yds: 0.22 };
export const ONE_SIDED_VIG = 1.08; // a "Yes"/"Over" price with no opposite side: strip ~8% margin
export const FANTASY_CV = 0.45; // NFL fantasy-score sd as a share of the projection (for hit %); NBA uses SPORTS.nba.cv

export const implied = (a) => {
  a = Number(String(a).replace("+", ""));
  return a > 0 ? 100 / (a + 100) : -a / (-a + 100);
};
export const devig = (over, under) => {
  const po = implied(over), pu = implied(under);
  return po / (po + pu);
};

// Acklam's inverse normal CDF
export function invNorm(p) {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) return -invNorm(1 - p);
  const q = p - 0.5, r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
export function normCdf(x) {
  // Abramowitz-Stegun 7.1.26 via erf
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

export function poissonOver(lam, line) {
  const k = Math.floor(line);
  let term = Math.exp(-lam), cdf = term;
  for (let i = 1; i <= k; i++) { term *= lam / i; cdf += term; }
  return 1 - cdf;
}
export function poissonMean(line, pOver) {
  let lo = 1e-6, hi = Math.max(50, line * 4);
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (poissonOver(mid, line) < pOver) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

export function statMean(model, stat, line, pOver) {
  const p = Math.min(Math.max(pOver, 0.01), 0.99);
  if (model === "anytime") return -Math.log(1 - p); // expected rush/rec TDs from anytime-TD odds
  if (model === "poisson" || (model === "count" && line < 1)) return poissonMean(line, p); // 0.5 lines (INTs, 1+ TD)
  const z = invNorm(p);
  if (model === "count") return Math.max(0, line + z * Math.sqrt(line)); // receptions, pass TDs, reb/ast/stl/blk/TO: Poisson-sized spread
  if (model === "points") return Math.max(0, line + z * Math.max(4, 0.25 * line)); // NBA points
  return Math.max(0, line * (1 + YARDS_CV[stat] * z)); // yards
}

export const fantasyPoints = (stats) => Object.entries(stats).reduce((t, [k, v]) => t + SCORING[k] * v, 0);
export function hitProb(proj, line, sport = "nfl") {
  const sd = Math.max(2, (sport === "nba" ? SPORTS.nba.cv : FANTASY_CV) * proj);
  return 1 - normCdf((line - proj) / sd);
}

/** One row for a PrizePicks line, given averaged book stats {stat: mean} and book counts. Null if the main stat isn't covered. */
/** Markets a player needs before a projection is shown (so a missing line isn't silently counted as 0). */
export function requiredStats(position, stats, sport = "nfl") {
  if (sport === "nba") return ["pts", "reb", "ast", "stl", "blk", "tov"];
  const pos = (position || "").toUpperCase();
  if (pos === "QB" || (!pos && "pass_yds" in stats)) return ["pass_yds", "pass_tds", "ints", "rush_yds", "tds"];
  if (pos === "RB") return ["receptions", "rec_yds", "rush_yds", "tds"];
  return ["receptions", "rec_yds", "tds"];
}

/** One row for a PrizePicks line, or {waiting, missing} if any required book line isn't up yet. */
// `offered` (optional): stats the books are posting at all this slate; a market nobody posts isn't required.
// No sportsbook posts NBA turnovers, so when there's no line we estimate them from points and assists
// (e.g. 28 pts / 8 ast ~ 3.3 TO, 10 pts / 2 ast ~ 1.2 TO). Shown as "TO (est.)".
export const estTurnovers = (pts, ast) => 0.05 * pts + 0.2 * ast + 0.3;

export function project(pp, stats, books, sport = "nfl", offered = null) {
  let estimated = [];
  if (sport === "nba" && !("tov" in stats) && "pts" in stats && "ast" in stats) {
    stats = { ...stats, tov: estTurnovers(stats.pts, stats.ast) };
    books = { ...books, tov: 0 };
    estimated = ["tov"];
  }
  const missing = requiredStats(pp.position, stats, sport).filter((k) => !(k in stats) && (!offered || offered.has(k))).map((k) => LABELS[k]);
  if (missing.length) return { waiting: true, missing };
  const proj = fantasyPoints(stats);
  const diff = proj - pp.line;
  const pMore = hitProb(proj, pp.line, sport);
  const r2 = (x) => Math.round(x * 100) / 100;
  return {
    player: pp.player, team: pp.team, opp: pp.opp, position: pp.position, line: pp.line, start: pp.start, photo: pp.photo || pp.image || null, token: pp.token || null,
    projection: r2(proj), edge: r2(diff), edge_pct: pp.line ? Math.round((diff / pp.line) * 10000) / 10000 : null,
    pick: diff > 0 ? "More" : "Less", hit_pct: Math.round((diff > 0 ? pMore : 1 - pMore) * 10000) / 10000,
    breakdown: Object.entries(stats).sort((a, b) => Math.abs(SCORING[b[0]] * b[1]) - Math.abs(SCORING[a[0]] * a[1]))
      .map(([k, v]) => ({ stat: estimated.includes(k) ? LABELS[k] + " (est.)" : LABELS[k], mean: r2(v), points: r2(SCORING[k] * v), books: books[k], estimated: estimated.includes(k) || undefined })),
    missing: [],
  };
}

export const normName = (n) => (n || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/[^a-z ]/g, "").split(/\s+/).filter((w) => w && !["jr", "sr", "ii", "iii", "iv", "v"].includes(w)).join(" ");
