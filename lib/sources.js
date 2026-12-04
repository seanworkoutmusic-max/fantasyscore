// Data sources: OddsBlaze (sportsbook props) and PrizePicks (Fantasy Score lines).
import { SPORTS, devig, implied, statMean, normName, ONE_SIDED_VIG } from "./model.js";

const ODDSBLAZE = "https://odds.oddsblaze.com/";
export const BOOKS = (process.env.BOOKS || "draftkings,fanduel,betmgm,caesars,fanatics,hard-rock").split(",").map((s) => s.trim()).filter(Boolean);
const ppUrl = (league) => `https://api.prizepicks.com/projections?league_id=${league}&per_page=1000&single_stat=true&game_mode=pickem`;
const sportOf = (s) => (SPORTS[s] ? s : "nfl");
const PP_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  Accept: "application/json", Referer: "https://app.prizepicks.com/", Origin: "https://app.prizepicks.com",
};

const cache = new Map(); // survives while the serverless instance is warm
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const v = await fn();
  cache.set(key, { t: Date.now(), v });
  return v;
}

/** "17778021-o-14.5" from any PrizePicks link (or object holding one), forced to the over side. */
export function ppToken(x) {
  const m = (typeof x === "string" ? x : JSON.stringify(x || "")).match(/projections=([^"&\s,]+)/);
  if (!m) return null;
  const t = decodeURIComponent(m[1]).split(",")[0];
  return /^\d+-[ou]-/.test(t) ? t.replace(/-u-/, "-o-") : null;
}

const num = (p) => Number(String(p).replace("+", ""));

/** One book's props for a sport: { player: {name, game, stat: {line: {over, under}}} } plus status. */
async function bookProps(book, sport = "nfl") {
  const { markets: MARKETS, ob } = SPORTS[sport];
  return cached(`ob:${sport}:${book}`, 120_000, async () => {
    const url = `${ODDSBLAZE}?${new URLSearchParams({ key: (process.env.ODDSBLAZE_API_KEY || "").trim(), sportsbook: book, league: ob, market: Object.keys(MARKETS).join(","), live: "false" })}`;
    const r = await fetch(url);
    if (!r.ok) return { book, status: r.status, players: {} };
    const d = await r.json();
    const players = {};
    for (const e of d.events || []) {
      const game = { away: e.teams?.away?.abbreviation || e.teams?.away?.name, home: e.teams?.home?.abbreviation || e.teams?.home?.name, start: e.date };
      for (const o of e.odds || []) {
        if (!(o.market in MARKETS)) continue;
        const sel = o.selection || {};
        const name = (o.player && o.player.name) || sel.name;
        const side = sel.side;
        if (!name || !["Over", "Under", "Yes", "No"].includes(side) || o.price == null) continue;
        const k = normName(name);
        const p = (players[k] ||= { name, game, stats: {} });
        const line = sel.line == null ? 0.5 : Number(sel.line);
        const slot = ((p.stats[MARKETS[o.market][0]] ||= {})[line] ||= {});
        slot[side === "Over" || side === "Yes" ? "over" : "under"] = num(o.price);
      }
    }
    return { book, status: 200, players };
  });
}

/** Pick each book's main line (two-way price closest to 50/50) and turn it into a mean. */
function bookMean(stat, model, lines) {
  let best = null;
  for (const [line, s] of Object.entries(lines)) {
    let p, two = false;
    if (s.over != null && s.under != null) { p = devig(s.over, s.under); two = true; }
    else if (s.over != null && model === "anytime") p = implied(s.over) / ONE_SIDED_VIG;
    else continue;
    const score = (two ? 0 : 1) + Math.abs(p - 0.5);
    if (!best || score < best.score) best = { score, line: Number(line), p, over: s.over, under: s.under };
  }
  return best ? { mean: statMean(model, stat, best.line, best.p), line: best.line, over: best.over, under: best.under ?? null, fair: best.p } : null;
}

/** { normName: {name, game, stats: {stat: mean}, books: {stat: n}} } averaged over books, plus per-book status. */
export async function sportsbookProjections(sport = "nfl") {
  sport = sportOf(sport);
  const MARKETS = SPORTS[sport].markets;
  if (!process.env.ODDSBLAZE_API_KEY) throw new Error("ODDSBLAZE_API_KEY is not set");
  const res = await Promise.allSettled(BOOKS.map((b) => bookProps(b, sport)));
  const status = {}, sums = {};
  res.forEach((r, i) => {
    const b = BOOKS[i];
    if (r.status !== "fulfilled") { status[b] = "error"; return; }
    status[b] = r.value.status === 200 ? Object.keys(r.value.players).length : `HTTP ${r.value.status}`;
    for (const [k, p] of Object.entries(r.value.players)) {
      const s = (sums[k] ||= { name: p.name, game: p.game, vals: {}, detail: {} });
      for (const [stat, lines] of Object.entries(p.stats)) {
        const model = Object.values(MARKETS).find(([st]) => st === stat)[1];
        const m = bookMean(stat, model, lines);
        if (m == null) continue;
        (s.vals[stat] ||= []).push(m.mean);
        (s.detail[stat] ||= []).push({ book: b, line: m.line, over: m.over, under: m.under, fair: Math.round(m.fair * 1000) / 1000 });
      }
    }
  });
  const out = {};
  for (const [k, s] of Object.entries(sums)) {
    const stats = {}, books = {};
    for (const [stat, v] of Object.entries(s.vals)) { stats[stat] = v.reduce((a, b) => a + b, 0) / v.length; books[stat] = v.length; }
    out[k] = { name: s.name, game: s.game, stats, books, detail: s.detail };
  }
  return { players: out, status };
}

/** Standard Fantasy Score lines from PrizePicks. Falls back to SportsGameOdds, then OddsBlaze's "prizepicks" feed, if PrizePicks blocks the server. */
export async function prizepicksLines(sport = "nfl") {
  sport = sportOf(sport);
  const cfg = SPORTS[sport];
  return cached(`pp:${sport}`, 120_000, async () => {
    let direct = null;
    try {
      const r = await fetch(ppUrl(cfg.ppLeague), { headers: PP_HEADERS });
      if (r.ok) direct = await r.json();
      else direct = { error: r.status };
    } catch (e) { direct = { error: e.message }; }
    if (direct && !direct.error) {
      const players = Object.fromEntries((direct.included || []).filter((i) => i.type === "new_player").map((i) => [i.id, i.attributes || {}]));
      const rows = [];
      for (const p of direct.data || []) {
        const a = p.attributes || {};
        if (a.stat_type !== "Fantasy Score" || (a.odds_type || "standard") !== "standard" || a.is_promo) continue;
        const pl = players[p.relationships?.new_player?.data?.id] || {};
        const name = pl.display_name || pl.name;
        if (!name || pl.combo) continue;
        rows.push({ player: name, key: normName(name), team: pl.team, opp: a.description, position: pl.position, line: Number(a.line_score), start: a.start_time, image: pl.image_url, token: p.id ? `${p.id}-o-${a.line_score}` : null });
      }
      return { rows, source: "PrizePicks" };
    }
    let sgoErr = null;
    if (process.env.SPORTSGAMEODDS_API_KEY) {
      try {
        const rows = await sgoPrizepicks(cfg.sgo);
        if (rows.length) return { rows, source: "SportsGameOdds (PrizePicks)" };
        sgoErr = `no ${cfg.sgo} Fantasy Score lines`;
      } catch (e) { sgoErr = e.message; }
    }
    if (process.env.ODDSBLAZE_API_KEY) {
      const url = `${ODDSBLAZE}?${new URLSearchParams({ key: (process.env.ODDSBLAZE_API_KEY || "").trim(), sportsbook: "prizepicks", league: cfg.ob, market: "Player Fantasy Score", live: "false" })}`;
      try {
        const r = await fetch(url);
        if (r.ok) {
          const rows = [];
          for (const e of (await r.json()).events || []) {
            for (const o of e.odds || []) {
              const sel = o.selection || {};
              const name = (o.player && o.player.name) || sel.name;
              if (!name || sel.side !== "Over" || sel.line == null) continue;
              rows.push({ player: name, key: normName(name), team: o.player?.team?.abbreviation, opp: null, position: o.player?.position, line: Number(sel.line), start: e.date, token: ppToken(o) });
            }
          }
          if (rows.length) return { rows, source: "OddsBlaze (PrizePicks)" };
        }
      } catch { /* fall through */ }
    }
    const why = [`PrizePicks ${direct?.error ?? "no response"}`];
    why.push(process.env.SPORTSGAMEODDS_API_KEY ? `SportsGameOdds ${sgoErr}` : "SPORTSGAMEODDS_API_KEY not set");
    return { rows: [], source: null, error: `PrizePicks lines unavailable (${why.join("; ")})` };
  });
}

/** PrizePicks NFL Fantasy Score lines via SportsGameOdds (works when PrizePicks blocks the server). */
async function sgoPrizepicks(league = "NFL") {
  const rows = [];
  let cursor = null;
  for (let page = 0; page < 6; page++) {
    const params = new URLSearchParams({ leagueID: league, oddsAvailable: "true", started: "false", limit: "50", bookmakerID: "prizepicks",
      oddID: "fantasyScore-PLAYER_ID-game-ou-over" });
    if (cursor) params.set("cursor", cursor);
    const r = await fetch(`https://api.sportsgameodds.com/v2/events?${params}`, { headers: { "x-api-key": process.env.SPORTSGAMEODDS_API_KEY.trim() } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    for (const e of d.data || []) {
      const short = Object.fromEntries(["home", "away"].map((s) => [e.teams?.[s]?.teamID, e.teams?.[s]?.names?.short]));
      for (const o of Object.values(e.odds || {})) {
        if (o.sideID !== "over" || o.statID !== "fantasyScore") continue;
        const pp = o.byBookmaker?.prizepicks;
        if (!pp || pp.available === false || pp.overUnder == null) continue;
        const p = e.players?.[o.playerID] || {};
        const name = p.name || [p.firstName, p.lastName].filter(Boolean).join(" ");
        if (!name) continue;
        const team = short[p.teamID] || "";
        const opp = Object.values(short).find((t) => t && t !== team) || "";
        rows.push({ player: name, key: normName(name), team, opp, position: p.position, line: Number(pp.overUnder), start: e.status?.startsAt, token: ppToken(pp.deeplink || pp) });
      }
    }
    cursor = d.nextCursor;
    if (!cursor) break;
  }
  return rows;
}
