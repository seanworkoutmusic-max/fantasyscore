import { project } from "../lib/model.js";

// NBA team codes differ by source; normalize to ESPN's (GS, NY, SA, NO, UTAH, WSH, ...).
const NBA_CANON = { GSW: "GS", NYK: "NY", SAS: "SA", NOP: "NO", NOR: "NO", UTA: "UTAH", WAS: "WSH", BRK: "BKN", PHO: "PHX", CHO: "CHA" };
const canon = (sport, t) => (sport === "nba" && t ? NBA_CANON[String(t).toUpperCase()] || String(t).toUpperCase() : t);
import { prizepicksLines, sportsbookProjections } from "../lib/sources.js";
import { NFL_SCORING, NBA_SCORING } from "../lib/model.js";
const SPORT_STATS = { nfl: NFL_SCORING, nba: NBA_SCORING };
import { players as espnPlayers } from "../lib/espn.js";

export default async function handler(req, res) {
  try {
    const q = req.query?.sport ?? new URL(req.url || "/", "http://x").searchParams.get("sport");
    const sport = q === "nba" ? "nba" : "nfl";
    const [pp, sb] = await Promise.all([prizepicksLines(sport), sportsbookProjections(sport)]);
    const teams = Object.values(sb.players).flatMap((p) => [p.game?.away, p.game?.home]).concat(pp.rows.map((r) => r.team));
    const espn = await espnPlayers(teams, sport);
    // A market no book is posting this slate (e.g. turnovers) isn't required, so it can't hide every player.
    const offered = new Set(Object.values(sb.players).flatMap((p) => Object.keys(p.stats)));
    const rows = [], unmatched = [], waiting = [], games = {};
    for (const line of pp.rows) {
      const e = espn[line.key];
      if (e) { line.position ||= e.position; line.photo = e.photo; if (sport === "nba") line.team ||= e.team; }
      line.team = canon(sport, line.team); line.opp = canon(sport, line.opp);
      const b = sb.players[line.key];
      const row = b ? project(line, b.stats, b.books, sport, offered) : null;
      if (!row) { unmatched.push(line.player); continue; }
      if (row.waiting) { waiting.push({ player: line.player, team: line.team, position: line.position, line: line.line, missing: row.missing }); continue; }
      row.odds = b.detail;
      const g0 = b.game || {};
      const g = { ...g0, away: canon(sport, g0.away), home: canon(sport, g0.home) };
      row.game = g;
      if (!row.team || !row.opp) {
        row.team ||= "";
        row.opp ||= row.team === g.home ? g.away : row.team === g.away ? g.home : "";
      }
      const gk = `${g.away}@${g.home}`;
      games[gk] ||= { key: gk, ...g, lines: 0 };
      games[gk].lines++;
      row.sport = sport;
      rows.push(row);
    }
    rows.sort((a, b) => Math.abs(b.edge_pct || 0) - Math.abs(a.edge_pct || 0));
    res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=120");
    res.status(200).json({
      rows, unmatched: [...new Set(unmatched)].sort(), waiting: waiting.sort((a, b) => a.player.localeCompare(b.player)),
      games: Object.values(games).sort((a, b) => String(a.start).localeCompare(String(b.start))),
      prizepicks: { source: pp.source, error: pp.error || null, lines: pp.rows.length },
      sport, not_offered: Object.keys(SPORT_STATS[sport]).filter((k) => !offered.has(k)),
      books: sb.status, updated_at: new Date().toISOString(),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
