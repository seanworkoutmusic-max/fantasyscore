// Sharp Combos' "Move": what the sportsbooks think each leg is worth when a combo is bought, and again 30 minutes later (or at tip-off, if that's sooner).
// Only sportsbook odds count here, with the vig taken out. Kalshi's own prices are never used. The Railway recorder runs this; it needs ODDSBLAZE_API_KEY.
import { bookOffers, kalshiSides, plan } from "./arbs.js";
import { BOOKS } from "./builder.js";

export const CHECK_MS = 30 * 60_000, LEAST = 2; // books needed on every leg, the same ones both times
const BASE_MS = 10 * 60_000, LATE_MS = 60 * 60_000, VIG = 1.07;
const keyOf = (o) => `${o.g}~${o.who || (o.team ? "@" + o.team : "")}|${o.stat === "margin" ? (o.ml ? "ml" : "spread") : o.stat}|${o.line}|${o.side}`;
const gameOf = (k) => k.split("~")[0], flip = (k) => k.slice(0, -1) + (k.endsWith("o") ? "u" : "o");
const median = (xs) => { const s = [...xs].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const PLAN = Object.fromEntries(["nba", "nfl"].map((lg) => { const a = plan(lg, "game"), b = plan(lg, "x"); return [lg, { markets: Object.keys({ ...a.books, ...b.books }), kalshi: { ...a.kalshi, ...b.kalshi } }]; }));

/** The same bet at a sportsbook, or null if books don't post it (halves, double-doubles). */
export function legKey(m, side) {
  const x = /^KX(NBA|NFL)([A-Z0-9]*)-/.exec(m?.ticker || ""); if (!x) return null;
  const lg = x[1].toLowerCase(), stat = PLAN[lg].kalshi[x[2].replace(/PROT$/, "")], s = stat && kalshiSides(m, stat, lg);
  return s ? keyOf(s[side === "no" ? "no" : "yes"]) : null;
}
/** One book's offers -> { key: [chance, 1 if it posts both sides] }, only for the bets asked about. */
export function bookChances(offers, want) {
  const cost = new Map(), out = {}; for (const o of offers) { const k = keyOf(o); if (want.has(k) || want.has(flip(k))) cost.set(k, Math.min(cost.get(k) ?? 9, o.cost)); }
  for (const k of want) { const p = cost.get(k), q = cost.get(flip(k)); if (p != null) out[k] = q != null ? [p / (p + q), 1] : [p / VIG, 0]; }
  return out;
}
/** How much the legs gained between two looks: 0.05 is 5%. Null when a leg doesn't have enough of the same books both times. */
export function moved(q, before, after) {
  let d = 1;
  for (const k of q) {
    const a = before[k] || {}, b = after[k] || {}, both = Object.keys(a).filter((x) => b[x] && a[x][1] === b[x][1]); if (both.length < LEAST) return null;
    d *= median(both.map((x) => b[x][0])) / median(both.map((x) => a[x][0]));
  }
  return Math.min(3, d - 1);
}

export class BookLines {
  constructor({ key, fetchImpl = fetch, now = Date.now }) { Object.assign(this, { key, fetchImpl, now, bets: new Map(), last: {}, starts: {}, ok: null, done: 0 }); }
  get on() { return Boolean(this.key); }
  /** Starts following a bet. False if a leg isn't something books post. */
  follow(id, t, keys) { if (!this.on || !keys.length || keys.some((k) => !k)) return false; this.bets.set(id, { t, q: [...new Set(keys)], base: null }); return true; }
  async refresh() {
    const want = new Set([...this.bets.values()].flatMap((b) => b.q)), lgs = new Set(), now = this.now(), px = {}, failed = []; if (!want.size) return null;
    for (const lg of ["nba", "nfl"]) if ([...want].some((k) => this.lg?.[gameOf(k)] === lg || !this.lg?.[gameOf(k)])) lgs.add(lg);
    for (const lg of lgs) for (const b of BOOKS) {
      try {
        const r = await this.fetchImpl(`https://odds.oddsblaze.com/?${new URLSearchParams({ key: this.key, sportsbook: b, league: lg, market: PLAN[lg].markets.join(","), live: "false" })}`, { signal: AbortSignal.timeout(30_000) });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const offers = bookOffers(await r.json(), b, lg, false, now); for (const o of offers) { this.starts[o.g] = o.start; (this.lg ||= {})[o.g] = lg; }
        for (const [k, v] of Object.entries(bookChances(offers, want))) (px[k] ||= {})[b] = v;
      } catch (e) { failed.push(b); this.why = /^HTTP \d+$/.test(e.message) ? e.message : "no response"; } // other error text could hold the key
    }
    if (failed.length >= lgs.size * BOOKS.length) throw new Error("no sportsbook odds: " + this.why);
    const last = {};
    for (const k of want) {
      const was = this.last[k], begun = this.starts[gameOf(k)] <= now;
      last[k] = begun ? was || {} : { ...px[k] }; // once a game starts, its last pregame price stands
      if (!begun && was) for (const b of failed) if (was[b] && !last[k][b]) last[k][b] = was[b];
    }
    for (const g in this.starts) if (this.starts[g] < now - 86400_000) { delete this.starts[g]; delete this.lg[g]; }
    this.last = last; this.ok = now; return px;
  }
  /** Looks at the books once -> [{ id, d }] for the bets whose 30 minutes are up. */
  async tick() {
    if (!this.on || !this.bets.size) return [];
    const px = await this.refresh(), now = this.now(), out = [];
    for (const [id, b] of this.bets) {
      if (!b.base) {
        if (b.q.every((k) => Object.keys(px[k] || {}).length >= LEAST)) b.base = Object.fromEntries(b.q.map((k) => [k, px[k]])); // the first look after the bet, so nothing before it counts
        else if (now - b.t > BASE_MS) this.bets.delete(id);
      } else if (now - b.t >= CHECK_MS) {
        const d = now - b.t > LATE_MS ? null : moved(b.q, b.base, this.last); this.bets.delete(id); if (d != null) { out.push({ id, d: +d.toFixed(4) }); this.done++; }
      }
    }
    return out;
  }
  dump() { return JSON.stringify({ bets: [...this.bets].filter(([, b]) => b.base), last: this.last, starts: this.starts, lg: this.lg }); }
  restore(s) { try { const x = JSON.parse(s); for (const [id, b] of x.bets) if (this.now() - b.t < LATE_MS && !this.bets.has(id)) this.bets.set(id, b); this.last = { ...x.last, ...this.last }; this.starts = { ...x.starts, ...this.starts }; this.lg = { ...x.lg, ...this.lg }; } catch { /* nothing handed over */ } }
}
