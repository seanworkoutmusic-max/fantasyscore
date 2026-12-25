// Odds screen: one bet per row with every place's price, for any line it's posted at. Uses the same feeds as the arb finder.
import { gather, confirmPoly, polyRead, betLink, canon, espnTeams, soFar, SPORT, EXTRA, mem as shared } from "./arbs.js";
import { normName } from "./model.js";
import { players as espnPlayers } from "./espn.js";

export const GAME_STATS = ["ml", "spread", "total"];
const extras = (league) => Object.values(EXTRA[league]);
export const statsOf = (league) => [...GAME_STATS, ...extras(league), ...new Set(Object.values(SPORT[league].books))];
const statOf = (o) => (o.stat === "margin" ? (o.ml ? "ml" : "spread") : o.stat);
const idOf = (o, per) => `${o.g}|${o.who || (o.team ? "@" + o.team : "")}|${statOf(o)}${per === "game" ? "" : "|" + per}`;

/** A bet named by any of the site's tabs, spelled the way this one does: "2026-12-25|LAR|JAX|Luka Doncic|pts" */
export function cleanId(league, id) {
  const [d, a, h, who = "", ...rest] = String(id).split("|"); return [d, canon(league, a) || a, canon(league, h) || h, who.startsWith("@") ? "@" + (canon(league, who.slice(1)) || who.slice(1)) : normName(who), ...rest].join("|");
}
/** The line most places post both ways; ties go to the one closest to even. */
export function mainLine(list) {
  const at = {}; for (const o of list) { const x = (at[o.line] ||= { line: o.line, o: {}, u: {} }); x[o.side][o.v] = Math.min(x[o.side][o.v] ?? 9, o.cost); }
  const avg = (m) => { const v = Object.values(m); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const all = Object.values(at).map((x) => { const both = Object.keys(x.o).filter((v) => x.u[v] != null).length, o = avg(x.o), u = avg(x.u); return { line: x.line, both, any: new Set([...Object.keys(x.o), ...Object.keys(x.u)]).size, off: o != null && u != null ? Math.abs(o - u) : 1 }; });
  return all.sort((a, b) => b.both - a.both || a.off - b.off || b.any - a.any)[0]?.line ?? null;
}
/** { line: { o: { venue: [odds, link, available] }, u: {...} } }, keeping each place's best price. */
function prices(list) {
  const px = {}, cost = {};
  for (const o of list) { const k = `${o.line}|${o.side}|${o.v}`; if (cost[k] <= o.cost) continue; cost[k] = o.cost; ((px[o.line] ||= { o: {}, u: {} })[o.side])[o.v] = [o.odds, betLink(o), ...(o.avail != null ? [Math.floor(o.avail)] : [])]; }
  return px;
}
/** stat: every bet of one kind at its main line. who (with no stat): one player's bets, each at its main line. id: one bet at all its lines.
 *  per: the whole game, a half or a quarter. books: only these places. */
export async function oddsScreen(league, { live = false, stat = null, who = null, id = null, per = "game", books = null, fetchImpl = fetch, scores, espn = espnPlayers, mem = shared } = {}) {
  if (id) id = cleanId(league, id);
  const extra = per === "game" && extras(league).includes(id ? id.split("|")[4] : who ? null : stat);
  const { done, offers: every, starts, boxOf } = await gather(league, { live, per: extra ? "x" : per, fetchImpl, mem, ...(scores ? { scores } : {}) });
  if (!every) return done({ players: [] });
  const offers = books ? every.filter((o) => books.includes(o.v)) : every;
  const groups = new Map(), people = new Map();
  for (const o of offers) {
    if (o.who) { const p = people.get(o.who) || { name: o.name, g: o.g, stats: new Set() }; p.stats.add(o.stat); people.set(o.who, p); }
    const k = idOf(o, per); if (id ? k !== id : who ? o.who !== who || (stat && statOf(o) !== stat) : statOf(o) !== stat) continue;
    const x = groups.get(k); if (x) x.push(o); else groups.set(k, [o]);
  }
  const picked = [...groups].map(([k, list]) => { const main = mainLine(list), lines = [...new Set(list.map((o) => o.line))].sort((a, b) => a - b); return { k, main, lines, list: id ? list : list.filter((o) => o.line === main), f: list[0], name: list.find((o) => o.name)?.name || null }; });
  const slugs = [...new Set(picked.flatMap((r) => r.list).filter((o) => o.v === "polymarket").map((o) => o.slug))].slice(0, 400);
  const [exact, faces] = await Promise.all([polyRead(slugs, live, { fetchImpl, mem }), id ? {} : espn(espnTeams(league, picked.filter((r) => r.f.who).map((r) => r.f.g)), league).catch(() => ({}))]);
  const order = statsOf(league), rows = picked.map((r) => {
    const { g, who: w } = r.f, [, away, home] = g.split("|"), face = w ? faces[w] : null, { players, ...score } = boxOf(g) || {}, st = statOf(r.f);
    return { id: r.k, league, who: w, player: w ? face?.name || r.name : null, team: face?.team || null, photo: face?.photo || null, stat: st, tt: r.f.team || null, per, has: w && per === "game" ? soFar(r.f.stat, players?.[w]) : null, main: r.main, lines: r.lines,
      game: { away, home, start: new Date(starts[g]).toISOString(), live, ...score }, px: prices(confirmPoly(r.list, exact, live)) };
  }).sort((a, b) => a.game.start.localeCompare(b.game.start) || a.game.home.localeCompare(b.game.home) || order.indexOf(a.stat) - order.indexOf(b.stat) || b.main - a.main);
  return done({ rows, ...(id || extra ? {} : { players: [...people].map(([k, p]) => [k, p.name, p.g.split("|").slice(1).join(" @ "), [...p.stats]]).sort((a, b) => a[1].localeCompare(b[1])) }) });
}
