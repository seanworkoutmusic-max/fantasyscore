// Player headshots (and positions) from ESPN NFL team rosters, cached for 12 hours.
import { normName } from "./model.js";

const ESPN_ABBR = { WAS: "wsh", JAC: "jax", LA: "lar" };
const cache = new Map();

async function roster(team) {
  const key = (ESPN_ABBR[team] || team || "").toLowerCase();
  if (!key) return {};
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 12 * 3600_000) return hit.v;
  let v = {};
  try {
    const r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/${key}/roster`);
    if (r.ok) {
      const d = await r.json();
      for (const group of d.athletes || []) {
        for (const a of group.items || []) {
          const name = a.fullName || a.displayName;
          if (name) v[normName(name)] = { photo: a.headshot?.href || null, position: a.position?.abbreviation || null };
        }
      }
    }
  } catch { /* no photos for this team */ }
  cache.set(key, { t: Date.now(), v });
  return v;
}

/** { normName: {photo, position} } across the given team abbreviations. */
export async function players(teams) {
  const maps = await Promise.all([...new Set(teams.filter(Boolean))].map(roster));
  return Object.assign({}, ...maps);
}
