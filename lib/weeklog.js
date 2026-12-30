// The week's history behind My Matchup's graph: how every NFL player's projection moved, and his live points.
// The Railway recorder writes it, and the page works out a matchup's win chance from it. Nothing about anyone's team is here.
// Saved per week as { t: [minutes], p: { "SF|brock purdy": [[i, points without catches, catches], ...] }, l: { SF: [[i, share of the game left], ...] }, s: { "SF|brock purdy": [[i, points, catches], ...] } }.
// i is a place in t, and a row is only added when a number changes.
const r2 = (x) => Math.round(x * 100) / 100;
export const weekKey = (id) => `fs:wl:${id}`;
export const emptyLog = () => ({ t: [], p: {}, l: {}, s: {} });

/** A player's projection without catches, and his catches: the page's fnPts split in two, so it can score any league. */
export function split(p) {
  const n = (k) => p.stats?.[k] || 0, r = p.pos === "K" ? 0 : n("receptions");
  if (p.pp != null) return [r2(p.pp - r), r2(r)];
  return [r2(p.pos === "K" ? n("kp") : 0.04 * n("pass_yds") + 4 * n("pass_tds") - n("ints") + 0.1 * (n("rush_yds") + n("rec_yds")) + 6 * n("tds")), r2(r)];
}
/** A defense's estimate from what the other team is expected to score, for a week saved without the full ones (defense.js). */
export const defense = (opp) => r2(Math.max(1, Math.min(14, 7.3 + (21.5 - opp) * 0.33)));

/** Adds one reading. week: a week from /api/fantasy, live: weekPoints() while games are on. */
export function addReading(log, now, { week = null, live = null } = {}) {
  const t = Math.round(now / 60_000); if (log.t.length && t <= log.t.at(-1)) return false;
  const i = log.t.length, put = (o, k, v) => { const a = (o[k] ||= []), was = a.at(-1); if (!was || v.some((x, j) => Math.abs(x - was[j + 1]) > 0.004)) a.push([i, ...v]); };
  if (week) {
    for (const p of week.players) { const v = split(p); if (v[0] || v[1]) put(log.p, `${p.team}|${p.key}`, v); }
    for (const d of week.defs || []) put(log.p, `${d.team}|def`, [d.pts, 0]);
    for (const g of week.games) if (g.implied && !week.defs?.length) { if (g.implied.away != null) put(log.p, `${g.home}|def`, [defense(g.implied.away), 0]); if (g.implied.home != null) put(log.p, `${g.away}|def`, [defense(g.implied.home), 0]); }
  }
  if (live) {
    for (const [team, g] of Object.entries(live.games)) if (g.state !== "pre") put(log.l, team, [g.left]);
    for (const [k, s] of Object.entries(live.players)) put(log.s, k, [r2(s.p), s.r]);
  }
  log.t.push(t); return true;
}

/** Run every minute: reads the lines hourly from the site, and live points every 2 minutes while games are on. */
export class WeekLog {
  constructor({ store, lines, points, now = Date.now }) { Object.assign(this, { store, lines, points, now, weeks: [], next: 0, liveAt: 0 }); }
  async tick() {
    const now = this.now(); let fresh = false;
    if (now >= this.next) { this.next = now + 5 * 60_000; this.weeks = (await this.lines()).weeks; this.next = now + 3600_000 - 20_000; fresh = true; }
    const on = (w) => w.games.some((g) => g.start <= now && now < g.start + 5 * 3600_000), live = this.weeks.some(on) && now - this.liveAt >= 110_000; if (live) this.liveAt = now;
    let bad = null;
    for (const w of this.weeks) try {
      let pts = null; if (live && on(w)) try { pts = await this.points(w.season, w.week); } catch (e) { bad = e; } // the lines are still saved without the live points
      const up = fresh && w.games.some((g) => g.start > now) ? w : null; if (!pts && !up) continue;
      const [old] = await this.store([["GET", weekKey(w.id)]]), log = old ? JSON.parse(old) : emptyLog();
      if (addReading(log, now, { week: up, live: pts })) await this.store([["SET", weekKey(w.id), JSON.stringify(log), "EX", String(60 * 86400)]]);
    } catch (e) { bad = e; if (fresh) this.next = now + 5 * 60_000; }
    if (bad) throw bad;
  }
}
