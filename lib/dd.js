// PrizePicks double-double board from prizepicksapi.com.
// Each player with a Double-Double line gets two 3-leg routes:
//   Assists route:  Double-Double + Assists o9.5 + Pts+Asts o19.5
//   Rebounds route: Double-Double + Rebounds o9.5 + Pts+Rebs o19.5
import { normName } from "./model.js";

const API = "https://prizepicksapi.com/api/v1/projections";
// stat label on PrizePicks -> [our key, line we want (null = any)]
export const DD_STATS = {
  "Double-Double": ["dd", null],
  Assists: ["ast", 9.5],
  "Pts+Asts": ["pa", 19.5],
  Rebounds: ["reb", 9.5],
  "Pts+Rebs": ["pr", 19.5],
};
export const ROUTES = { assists: ["dd", "ast", "pa"], rebounds: ["dd", "reb", "pr"] };
const TTL = 10 * 60_000; // each refresh costs API credits, so keep results for 10 minutes

let memo = null;

/** "pp_17892786" + 0.5 -> "17892786-o-0.5" (PrizePicks link token, More side). */
export const ddToken = (id, line) => `${String(id).replace(/^pp_/, "")}-o-${line}`;

async function fetchStat(stat, key) {
  const qs = new URLSearchParams({ league: "NBA", view: "compact", limit: "1000", stat });
  const r = await fetch(`${API}?${qs}`, { headers: {
    Authorization: `Bearer ${key}`,
    "X-User-Request": "PrizePicks DD tab: double-double plus 9.5 assists/rebounds and 19.5 pts+asts/pts+rebs lines for NBA players",
  } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`prizepicksapi ${stat}: ${d.error?.message || d.error || "HTTP " + r.status}`);
  return { rows: d.data || [], credits: r.headers.get?.("X-Credits-Remaining") ?? null };
}

/** Group raw projection rows into players with their DD legs. Pure, so it is easy to test. */
export function buildBoard(rows) {
  const players = {};
  for (const p of rows) {
    const spec = DD_STATS[p.stat];
    if (!spec || (p.period && p.period !== "Full game")) continue;
    const [k, want] = spec;
    if (want != null && Number(p.line) !== want) continue;
    if (Array.isArray(p.sides) && !p.sides.includes("more")) continue;
    const id = normName(p.player) + "|" + (p.team || "");
    const pl = (players[id] ||= { player: p.player, key: normName(p.player), team: p.team || "", opp: p.opponent || "", start: p.starts_at || null, legs: {} });
    const leg = { id: p.id, line: Number(p.line), tier: p.tier || "standard", token: ddToken(p.id, p.line) };
    // A player can have more than one DD row (e.g. two tiers); keep the first standard one, else the first seen.
    if (!pl.legs[k] || (pl.legs[k].tier !== "standard" && leg.tier === "standard")) pl.legs[k] = leg;
  }
  const out = Object.values(players).filter((p) => p.legs.dd).map((p) => {
    const routes = {};
    for (const [name, keys] of Object.entries(ROUTES)) {
      const legs = keys.map((k) => p.legs[k] || null);
      routes[name] = { complete: legs.every(Boolean), link: legs.every(Boolean) ? `https://app.prizepicks.com/?projections=${legs.map((l) => l.token).join(",")}` : null };
    }
    return { ...p, routes };
  });
  out.sort((a, b) => String(a.start).localeCompare(String(b.start)) || a.player.localeCompare(b.player));
  return out;
}

/** { players, credits_left, updated_at }. Cached for 10 minutes per warm instance. */
export async function ddBoard() {
  const key = (process.env.PRIZEPICKSAPI_KEY || "").trim();
  if (!key) throw new Error("PRIZEPICKSAPI_KEY is not set in Vercel");
  if (memo && Date.now() - memo.t < TTL) return memo.v;
  const res = await Promise.all(Object.keys(DD_STATS).map((s) => fetchStat(s, key)));
  const credits = res.map((r) => (r.credits == null ? null : Number(r.credits))).filter((c) => c != null);
  const v = { players: buildBoard(res.flatMap((r) => r.rows)), credits_left: credits.length ? Math.min(...credits) : null, updated_at: new Date().toISOString() };
  memo = { t: Date.now(), v };
  return v;
}
