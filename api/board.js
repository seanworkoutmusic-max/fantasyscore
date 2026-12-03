import { project } from "../lib/model.js";
import { prizepicksLines, sportsbookProjections } from "../lib/sources.js";
import { players as espnPlayers } from "../lib/espn.js";

export default async function handler(req, res) {
  try {
    const [pp, sb] = await Promise.all([prizepicksLines(), sportsbookProjections()]);
    const teams = Object.values(sb.players).flatMap((p) => [p.game?.away, p.game?.home]).concat(pp.rows.map((r) => r.team));
    const espn = await espnPlayers(teams);
    const rows = [], unmatched = [], waiting = [], games = {};
    for (const line of pp.rows) {
      const e = espn[line.key];
      if (e) { line.position ||= e.position; line.photo = e.photo; }
      const b = sb.players[line.key];
      const row = b ? project(line, b.stats, b.books) : null;
      if (!row) { unmatched.push(line.player); continue; }
      if (row.waiting) { waiting.push({ player: line.player, team: line.team, position: line.position, line: line.line, missing: row.missing }); continue; }
      row.odds = b.detail;
      const g = b.game || {};
      row.game = g;
      if (!row.team || !row.opp) {
        row.team ||= "";
        row.opp ||= row.team === g.home ? g.away : row.team === g.away ? g.home : "";
      }
      const gk = `${g.away}@${g.home}`;
      games[gk] ||= { key: gk, ...g, lines: 0 };
      games[gk].lines++;
      rows.push(row);
    }
    rows.sort((a, b) => Math.abs(b.edge_pct || 0) - Math.abs(a.edge_pct || 0));
    res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=120");
    res.status(200).json({
      rows, unmatched: [...new Set(unmatched)].sort(), waiting: waiting.sort((a, b) => a.player.localeCompare(b.player)),
      games: Object.values(games).sort((a, b) => String(a.start).localeCompare(String(b.start))),
      prizepicks: { source: pp.source, error: pp.error || null, lines: pp.rows.length },
      books: sb.status, updated_at: new Date().toISOString(),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
