// Player headshots (and positions) from ESPN team rosters, cached for 12 hours.
import { normName } from "./model.js";

const NFL_ABBR = { WAS: "wsh", JAC: "jax", LA: "lar" };
// All 30 NBA teams by ESPN's own abbreviations (team codes vary by source, so NBA just loads every roster).
const NBA_TEAMS = ["atl", "bos", "bkn", "cha", "chi", "cle", "dal", "den", "det", "gs", "hou", "ind", "lac", "lal", "mem", "mia", "mil", "min", "no", "ny", "okc", "orl", "phi", "phx", "por", "sac", "sa", "tor", "utah", "wsh"];
const PATH = { nfl: "football/nfl", nba: "basketball/nba" };
const cache = new Map();

async function roster(sport, key) {
  if (!key) return {};
  const ck = `${sport}:${key}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.t < (Object.keys(hit.v).length ? 12 * 3600_000 : 60_000)) return hit.v; // a roster that failed is tried again after a minute
  const v = {};
  try {
    const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/${PATH[sport]}/teams/${key}/roster`, { signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const d = await r.json();
      // NFL groups players by unit ({items: [...]}); NBA lists them directly.
      const list = (d.athletes || []).flatMap((g) => (g && Array.isArray(g.items) ? g.items : [g]));
      for (const a of list) {
        const name = a?.fullName || a?.displayName;
        if (name) v[normName(name)] = { name, photo: a.headshot?.href || null, position: a.position?.abbreviation || null, team: key.toUpperCase() };
      }
    }
  } catch { /* no photos for this team */ }
  cache.set(ck, { t: Date.now(), v });
  return v;
}

/** { normName: {photo, position, team} }. NFL: the given team abbreviations; NBA: every team. */
export async function players(teams, sport = "nfl") {
  const keys = sport === "nba" ? NBA_TEAMS : [...new Set(teams.filter(Boolean))].map((t) => (NFL_ABBR[t] || t).toLowerCase());
  const maps = await Promise.all(keys.map((k) => roster(sport, k)));
  return Object.assign({}, ...maps);
}
