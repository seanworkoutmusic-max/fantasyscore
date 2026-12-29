// Sharp Combos: big NBA and NFL combos bought on Kalshi, who bought them, and whether the sportsbooks moved their way afterwards (booklines.js).
// recorder/index.js runs this all day (Railway) and saves to the site's Redis; api/combos.js reads it back.
// Bettors are Kalshi's own anonymous codes, never names. Someone who hides their code shows up without one.
import { ALL_SERIES, NICK, parseGameCode } from "./kalshi.js";
import { NFL, canon, kalshiGame } from "./arbs.js";
import { normName } from "./model.js";
import { legKey } from "./booklines.js";
import { pattern, patterns, addResults, perCombo } from "./patterns.js";

const PLACEHOLDER = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"; // what Kalshi shows for a hidden bettor
export const KEYS = { bets: "fs:combo:bets", state: "fs:combo:state", beat: "fs:combo:beat", hist: "fs:combo:hist", carry: "fs:combo:carry", pats: "fs:combo:pats", lines: "fs:combo:lines" };
const MERGE_MS = 3000; // one bet often fills in pieces
const RFQ_MS = 20_000; // how long a closed price request can wait for its fill
const GIVE_UP_MS = 14 * 86400_000, MAX_BETS = 5000, MAX_WHO = 1500, SETTLE_AT_ONCE = 1500;
const SHARP = { n: 10, move: 0.02, z: 2 };
const num = (x) => (x == null || x === "" || !Number.isFinite(Number(x)) ? null : Number(x));

export const leagueOf = (legs) => {
  const ls = new Set(legs.map((l) => /^KX(NBA|NFL)/.exec(l.event_ticker || l.market_ticker || "")?.[1]?.toLowerCase() || "other"));
  return !ls.size || ls.has("other") ? null : ls.size > 1 ? "mixed" : [...ls][0];
};
/** What one side of a leg is worth: the middle of its market, or 1 or 0 once it's decided. Null when the market is too wide to say. */
export function legValue(m, side) {
  if (!m) return null;
  let y = m.result === "yes" ? 1 : m.result === "no" ? 0 : m.result === "scalar" ? num(m.settlement_value_dollars) : null;
  if (y == null) { const b = num(m.yes_bid_dollars), a = num(m.yes_ask_dollars); if (b == null || a == null || a <= b || a - b > 0.15) return null; y = (a + b) / 2; }
  return side === "no" ? 1 - y : y;
}
/** All legs multiplied. Ignores that legs in one game are linked, so it's only used to compare with what the combo cost. */
export function legsValue(legs, markets) {
  let p = 1; for (const l of legs) { const v = legValue(markets[l.t], l.s); if (v == null) return null; p *= v; }
  return p;
}
export const legName = (m, side) => { const a = String(m?.yes_sub_title || "").trim(), t = a || String(m?.title || m?.ticker || "").trim(); return (side === "no" ? "No: " : "") + t.slice(0, 90); };

/** The closed price request that fits a fill best. Two different bettors fitting equally well means we can't tell. */
export function matchRfq(rfqs, fill) {
  const fit = (r) => { const want = num(r.contracts) || (num(r.cost) ? num(r.cost) / fill.price : null); return want ? Math.max(want / fill.count, fill.count / want) : 2; };
  const xs = (rfqs || []).filter((r) => Math.abs(r.t - fill.t) <= RFQ_MS).map((r) => ({ who: r.who, f: fit(r) })).filter((x) => x.f <= 2.5).sort((a, b) => a.f - b.f);
  if (!xs.length || xs.some((x) => x.who !== xs[0].who && x.f < xs[0].f * 1.03)) return null;
  return xs[0].who && xs[0].who !== PLACEHOLDER ? xs[0].who : null;
}

/** { n, sharp, move, z, roi, ... } from the running totals kept for one bettor. */
export function rate(w) {
  const m = w.fm || 0, move = m ? w.fs / m : null, sd = m > 1 ? Math.sqrt(Math.max(0, w.fss / m - move * move) * (m / (m - 1))) : null, z = sd ? move / (sd / Math.sqrt(m)) : null; // f = sportsbook fair odds. Older records also hold m, ms and mss, from when Kalshi's prices were used
  return { n: w.n, risk: Math.round(w.risk), pnl: Math.round(w.pnl), settled: w.settled, wins: w.wins, roi: w.done ? w.pnl / w.done : null, moves: m, move, z, sharp: m >= SHARP.n && move >= SHARP.move && z >= SHARP.z };
}

const ZERO = () => ({ n: 0, risk: 0, done: 0, pnl: 0, settled: 0, wins: 0, fm: 0, fs: 0, fss: 0 });
const KEEP_BETS = 80, KEEP_S = 60 * 86400; // bets kept per bettor, and how long a bettor who stops betting is remembered
export const whoKey = (w) => (w ? String(w).slice(0, 16) : null); // enough to tell everyone apart, and a quarter of the space
/** One thing that happened to a bettor, added to their totals: a bet, how its legs moved, or how it ended. */
function apply(w, e) {
  if (e.k === "bet") { w.n++; w.risk += e.b.c * e.b.p; w.t = Math.max(w.t || 0, e.b.t); }
  else if (e.k === "move") { if (!e.again) { w.fm = (w.fm || 0) + 1; w.fs = (w.fs || 0) + e.d; w.fss = (w.fss || 0) + e.d * e.d; } }
  else { w.settled++; w.done += e.cost; w.pnl += e.back - e.cost; if (e.back > e.cost) w.wins++; }
}
/** Adds events to a saved record { w: totals, b: newest bets first }. Safe to repeat: anything already in it is skipped. */
export function mergeRecord(rec, events) {
  for (const e of events) {
    const id = e.k === "bet" ? e.b.id : e.id, b = rec.b.find((x) => x.id === id);
    if (e.k === "bet" ? b : e.k === "move" ? b?.f != null : b?.r != null) continue;
    apply(rec.w, e);
    if (e.k === "bet") { const { who: _, quiet: _q, asked: _a, ...x } = e.b; rec.b.unshift(x); } else if (b) b[e.k === "move" ? "f" : "r"] = e.k === "move" ? e.d : e.r;
  }
  rec.b.sort((a, b) => b.t - a.t); rec.b.length = Math.min(rec.b.length, KEEP_BETS);
  return rec;
}

export class Tracker {
  /** get(path) reads Kalshi, store(cmds) runs Redis commands. */
  constructor({ get, store, lines = null, min = 250, minWin = 5000, show = 500, now = Date.now, log = console.log }) {
    Object.assign(this, { get, store, lines, min, minWin, show, now, log, fills: new Map(), rfqs: new Map(), queue: [], fresh: [], open: new Map(), who: {}, marks: {}, news: new Map(), seen: { trades: 0, combos: 0, kept: 0, named: 0 }, dirty: false, started: now() });
  }
  async load() {
    const [rows, state, pats] = await this.store([["LRANGE", KEYS.bets, String(-MAX_BETS), "-1"], ["GET", KEYS.state], ["GET", KEYS.pats]]);
    this.pats = parse(pats, null); if (!this.pats) { const all = withMarks(rows, state); this.pats = { since: all.length ? Math.min(...all.map((b) => b.t)) : this.now(), t: addResults({}, perCombo(all)) }; this.patsDirty = true; } // starts from what is already saved
    try { const s = JSON.parse(state || "{}"); this.who = Object.fromEntries(Object.entries(s.who || {}).map(([k, v]) => [whoKey(k), v])); this.marks = s.marks || {}; } catch { this.log("saved state was unreadable, starting over"); }
    for (const r of rows || []) try { const b = JSON.parse(r); if (b.who) b.who = whoKey(b.who); const m = this.marks[b.id] || {}; if (m.r == null && this.now() - b.t < GIVE_UP_MS) this.open.set(b.id, b); } catch { /* skip a bad row */ }
  }
  /** Smaller open bets the last copy of the recorder handed over when it stopped. */
  async carryIn() {
    const [rows, , watched] = await this.store([["LRANGE", KEYS.carry, "0", "-1"], ["DEL", KEYS.carry], ["GET", KEYS.lines]]); let n = 0; if (watched) this.lines?.restore(watched);
    for (const r of rows || []) try { for (const b of JSON.parse(r)) if (!this.open.has(b.id)) { this.open.set(b.id, b); n++; } } catch { /* skip */ }
    return n;
  }
  async carryOut() {
    if (this.lines?.bets.size) await this.store([["SET", KEYS.lines, this.lines.dump(), "EX", "3600"]]);
    const xs = [...this.open.values()].filter((b) => b.quiet).slice(-6000); if (!xs.length) return;
    for (let i = 0; i < xs.length; i += 1000) await this.store([["RPUSH", KEYS.carry, JSON.stringify(xs.slice(i, i + 1000))], ["EXPIRE", KEYS.carry, "3600"]]);
  }
  tell(who, e) { if (!who) return; apply((this.who[who] ||= ZERO()), e); const q = this.news.get(who); if (q) q.push(e); else this.news.set(who, [e]); }
  /** Adds what's new to each bettor's permanent record, so nobody is forgotten when the short list fills up. */
  async savePeople() {
    const all = [...this.news.entries()].slice(0, 150); if (!all.length) return 0;
    for (const [w] of all) this.news.delete(w);
    try {
      const [old] = await this.store([["HMGET", KEYS.hist, ...all.map(([w]) => w)]]), set = [];
      all.forEach(([w, ev], i) => {
        let rec = null; try { rec = JSON.parse(old?.[i]); } catch { /* start over */ }
        if (!rec?.w) { rec = { w: this.who[w] ? { ...this.who[w] } : ZERO(), b: [] }; const totals = rec.w; rec.w = ZERO(); mergeRecord(rec, ev); rec.w = this.who[w] ? totals : rec.w; } // first save: the totals so far already include these
        else mergeRecord(rec, ev);
        set.push(w, JSON.stringify(rec)); this.who[w] = { ...rec.w }; for (const e of this.news.get(w) || []) apply(this.who[w], e);
      });
      await this.store([["HSET", KEYS.hist, ...set], ["HEXPIRE", KEYS.hist, String(KEEP_S), "FIELDS", String(all.length), ...all.map(([w]) => w)]]);
    } catch (e) { for (const [w, ev] of all) this.news.set(w, [...ev, ...(this.news.get(w) || [])]); throw e; }
    return all.length;
  }
  onTrade(m) {
    this.seen.trades++;
    const k = m.market_ticker || ""; if (!k.startsWith("KXMVE")) return;
    this.seen.combos++;
    const count = num(m.count_fp), price = num(m.yes_price_dollars); if ((m.taker_outcome_side || m.taker_side) !== "yes" || !(count > 0) || !(price > 0 && price < 1)) return; // buying No is cashing out or taking the other side
    const t = this.now(), f = this.fills.get(k);
    if (f) { f.count += count; f.cost += count * price; f.last = t; } else this.fills.set(k, { k, id: String(m.trade_id || `${k}|${t}`), t, last: t, count, cost: count * price });
  }
  onRfqClosed(m) {
    const k = m.market_ticker || ""; if (!k.startsWith("KXMVE")) return;
    const xs = this.rfqs.get(k), r = { who: m.creator_id || null, contracts: m.contracts_fp ?? m.contracts, cost: m.target_cost_dollars, t: this.now() };
    if (xs) xs.push(r); else this.rfqs.set(k, [r]);
  }
  /** Every second: finished fills that are big enough go in line to be looked up. */
  sweep() {
    const t = this.now();
    for (const [k, f] of this.fills) if (t - f.last >= MERGE_MS) {
      this.fills.delete(k);
      if (f.cost >= this.min || (f.count - f.cost >= this.minWin && f.cost >= 50)) { f.price = f.cost / f.count; f.who = matchRfq(this.rfqs.get(k), f); this.queue.push(f); }
    }
    for (const [k, xs] of this.rfqs) if (t - xs[xs.length - 1].t > RFQ_MS) this.rfqs.delete(k);
  }
  async markets(tickers) {
    const out = {}, all = [...new Set(tickers)];
    for (let i = 0; i < all.length; i += 50) for (const m of (await this.get(`/markets?limit=1000&tickers=${all.slice(i, i + 50).map(encodeURIComponent).join(",")}`)).markets || []) out[m.ticker] = m;
    return out;
  }
  /** Kalshi shows the bettor's code on a request once it has filled, which finds people the live feed missed. */
  async askWho(f) {
    const d = await this.get(`/communications/rfqs?limit=100&status=closed&market_ticker=${encodeURIComponent(f.k)}`).catch(() => null);
    return matchRfq((d?.rfqs || []).map((r) => ({ who: r.creator_id, contracts: r.contracts_fp, cost: r.target_cost_dollars, t: Date.parse(r.updated_ts || r.cancelled_ts || r.created_ts) })), f);
  }
  async lookUp() {
    const batch = this.queue.splice(0, 40); if (!batch.length) return 0;
    let combos, legs;
    try {
      combos = await this.markets(batch.map((f) => f.k));
      for (const f of batch) { f.raw = combos[f.k]?.mve_selected_legs || []; f.lg = leagueOf(f.raw); }
      legs = await this.markets(batch.filter((f) => f.lg).flatMap((f) => f.raw.map((l) => l.market_ticker)));
    } catch (e) { if (this.queue.length < 500) this.queue.push(...batch.filter((f) => (f.tries = (f.tries || 0) + 1) < 4)); throw e; }
    for (const f of batch.filter((x) => x.lg)) {
      const who = whoKey(f.who || (await this.askWho(f))), ls = f.raw.map((l) => ({ t: l.market_ticker, s: l.side === "no" ? "no" : "yes", n: legName(legs[l.market_ticker], l.side) }));
      const v = legsValue(ls, legs), b = { id: f.id, t: f.t, k: f.k, lg: f.lg, c: +f.count.toFixed(2), p: +f.price.toFixed(4), ...(who ? { who } : {}), ...(v > 0 ? { v: +v.toPrecision(5) } : {}), legs: ls };
      this.seen.kept++; if (who) this.seen.named++;
      // The same person buying the same combo again is one opinion, so only the first one is checked for movement.
      if (who && [...this.open.values()].some((o) => o.who === who && o.k === b.k)) b.again = 1;
      this.tell(who, { k: "bet", b });
      if (f.cost >= this.show || (who && rate(this.who[who]).sharp)) this.fresh.push(b); else b.quiet = 1; // smaller bets only count toward the bettor's record
      this.open.set(b.id, b); this.dirty = true; this.lines?.follow(b.id, b.t, f.raw.map((l) => legKey(legs[l.market_ticker], l.side)));
    }
    return batch.length;
  }
  /** 30 minutes on, how much more (or less) do the sportsbooks think the same legs are worth? */
  async checkMoves() {
    const done = (await this.lines?.tick()) || [];
    for (const { id, d } of done) { const b = this.open.get(id); if (!b) continue; if (!b.quiet) (this.marks[id] ||= {}).f = d; this.dirty = true; this.tell(b.who, { k: "move", id, d, again: b.again }); }
    return done.length;
  }
  async settle() {
    const t = this.now(), xs = [...this.open.values()].filter((b) => t - b.t > 3600_000).sort((a, b) => (a.asked || 0) - (b.asked || 0)).slice(0, SETTLE_AT_ONCE); if (!xs.length) return 0;
    const ms = await this.markets(xs.map((b) => b.k)), ended = []; let n = 0;
    for (const b of xs) {
      b.asked = t; const x = ms[b.k], worth = x?.result === "yes" ? 1 : x?.result === "no" ? 0 : x?.result === "scalar" ? num(x.settlement_value_dollars) : null; // injury protection can settle a combo in between
      if (worth == null) { if (t - b.t > GIVE_UP_MS) this.open.delete(b.id); continue; }
      const cost = b.c * b.p, back = b.c * worth; if (!b.quiet) (this.marks[b.id] ||= {}).r = +worth.toFixed(4); this.open.delete(b.id); n++; this.dirty = true;
      this.tell(b.who, { k: "end", id: b.id, r: +worth.toFixed(4), cost, back }); if (!b.quiet) ended.push({ ...b, r: worth });
    }
    if (ended.length && this.pats) { addResults(this.pats.t, perCombo(ended)); this.patsDirty = true; }
    return n;
  }
  /** New bets go out together, so this stays well inside a free Redis plan. */
  async saveBets() {
    const xs = this.fresh.splice(0); if (!xs.length) return 0;
    try { await this.store([["RPUSH", KEYS.bets, ...xs.map((b) => JSON.stringify(b))]]); } catch (e) { this.fresh.unshift(...xs); throw e; }
    return xs.length;
  }
  async saveState() {
    const { trades, combos, kept, named } = this.seen, beat = JSON.stringify({ t: this.now(), started: this.started, trades, combos, kept, named, min: this.min, show: this.show, moves: this.lines?.on ? { t: this.lines.ok, n: this.lines.done, wait: this.lines.bets.size } : null }), cmds = [["SET", KEYS.beat, beat]], was = this.dirty;
    if (was) {
      const top = Object.entries(this.who).sort((a, b) => (b[1].fm >= SHARP.n) - (a[1].fm >= SHARP.n) || b[1].t - a[1].t).slice(0, MAX_WHO), marks = Object.entries(this.marks).slice(-MAX_BETS);
      this.who = Object.fromEntries(top); this.marks = Object.fromEntries(marks);
      cmds.push(["SET", KEYS.state, JSON.stringify({ who: this.who, marks: this.marks })], ["LTRIM", KEYS.bets, String(-MAX_BETS), "-1"]);
    }
    if (this.patsDirty) { cmds.push(["SET", KEYS.pats, JSON.stringify(this.pats)]); this.patsDirty = false; }
    this.dirty = false;
    try { await this.store(cmds); } catch (e) { this.dirty = was; this.patsDirty = Boolean(this.pats); throw e; }
  }
}

const STAT = Object.fromEntries(Object.entries(ALL_SERIES).filter(([s]) => s !== "td").map(([s, k]) => [k, s])); // "KXNBAPTS" -> "pts"
/** The combo as Parlay Builder legs, so every book can price it. Null unless each leg is an NBA player's "N or more". */
export function slipOf(legs) {
  const best = {};
  for (const l of legs) {
    const p = String(l.t).split("-"), stat = STAT[p[0].replace(/PROT$/, "")], g = parseGameCode(p[1]), n = Number(p[p.length - 1]), key = normName(String(l.n).split(":")[0]);
    if (l.s !== "yes" || !stat || !g || p.length < 4 || !Number.isInteger(n) || n < 1 || !key) return null;
    const id = `${g.date}|${g.away}|${g.home}|${key}|${stat}`; best[id] = Math.max(best[id] || 0, n); // 8+ and 10+ points is just 10+
  }
  const xs = Object.entries(best); return xs.length >= 2 && xs.length <= 12 ? xs.map(([id, n]) => `${id}|${n}`).join(";") : null;
}

const UNIT = { PTS: "points", REB: "rebounds", AST: "assists", RA: "reb+ast", PR: "pts+reb", PA: "pts+ast", PRA: "pts+reb+ast", "3PT": "threes", STL: "steals", BLK: "blocks",
  RECYDS: "rec yards", REC: "catches", RSHYDS: "rush yards", RSHATT: "carries", PASSYDS: "pass yards", PASSTDS: "pass TDs", PASSCOMP: "completions", PASSATT: "pass attempts", PASSINT: "INTs" };
const PER = { "1H": "1st half", "2H": "2nd half", "1Q": "1st quarter", "2Q": "2nd quarter", "3Q": "3rd quarter", "4Q": "4th quarter" };
const nick = (lg, t) => { const n = (lg === "nfl" ? NFL : NICK)[t]; return n ? n.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") : t; };
/** A team or game leg in plain words, with whose logos to show: { text, sub, league, teams }. Null if the market isn't one of the usual kinds. */
function teamLeg(l, lg, kind, per, raw) {
  const p = String(l.t).split("-"), g = kalshiGame(lg, p[1]); if (!g) return null;
  const [, away, home] = g.split("|"), t = canon(lg, p[2]?.replace(/\d+$/, "")), mine = t === away || t === home, other = t === away ? home : away, no = l.s === "no", n = /over (\d+(?:\.\d+)?)/i.exec(raw)?.[1];
  const out = (text, teams) => ({ text: per ? `${text}, ${per}` : text, sub: `${away} @ ${home}`, league: lg, teams });
  if (kind === "TOTAL" && n) return out(`${no ? "Under" : "Over"} ${n} points`, [away, home]);
  if (!mine) return null;
  if (kind === "TEAMTOTAL" && n) return out(`${nick(lg, t)} ${no ? "under" : "over"} ${n} points`, [t]);
  if (kind === "SPREAD" && n) return no ? out(`${nick(lg, other)} +${n}`, [other]) : out(`${nick(lg, t)} -${n}`, [t]);
  if (kind === "GAME" || (per && (kind === "" || kind === "WINNER"))) return out(`${nick(lg, t)} ${no ? "not to win" : "to win"}`, [t]);
  return null;
}
/** Legs grouped by player, with the stat added (Kalshi just says "Cooper Flagg: 6+"): [{ name, key, league, parts: ["6+ assists"], prot }, { text: "Lions to win", teams: ["DET"] }] */
export function showLegs(legs) {
  const out = [], by = {};
  for (const l of legs) {
    const [, LG = "", all = ""] = /^KX(NBA|NFL)([A-Z0-9]*)/.exec(String(l.t)) || [], lg = LG.toLowerCase(), prot = all.endsWith("PROT"), base = prot ? all.slice(0, -4) : all, pc = /^(1H|2H|[1-4]Q)/.exec(base)?.[1], per = PER[pc], kind = pc ? base.slice(2) : base;
    const no = l.s === "no", raw = String(l.n).replace(/^No: /, ""), m = /^(.+?):\s*(\d+)\+$/.exec(raw);
    let say = m ? (kind === "TD" ? (no ? (m[2] === "1" ? "no TD" : `under ${m[2]} TDs`) : m[2] === "1" ? "TD" : `${m[2]}+ TDs`) : `${no ? "under " + m[2] : m[2] + "+"}${UNIT[kind] ? " " + UNIT[kind] : kind ? ` (${kind})` : ""}`) : kind === "2D" || kind === "3D" ? `${no ? "no " : ""}${kind === "2D" ? "double-double" : "triple-double"}` : null;
    if (!say) { out.push(teamLeg(l, lg, kind, per, raw) || { text: String(l.n) + (per ? `, ${per}` : "") }); continue; }
    if (per) say += `, ${per}`;
    const name = (m ? m[1] : raw.split(":")[0]).trim(), g = (by[lg + name] ||= (out.push({ name, key: normName(name), league: lg, parts: [] }), out[out.length - 1])); g.parts.push(say); if (prot) g.prot = 1;
  }
  return out;
}

const code = (w) => w.slice(0, 6).toUpperCase(), parse = (s, d) => { try { return JSON.parse(s) ?? d; } catch { return d; } };
const showBet = (x, m, w) => ({ id: x.id, t: x.t, league: x.lg, ticker: x.k, cost: +(x.c * x.p).toFixed(2), pays: +x.c.toFixed(2), price: x.p, legs: showLegs(x.legs), slip: m.r == null ? slipOf(x.legs) : null, who: w?.id || null, key: w?.key || null, sharp: Boolean(w?.sharp), ...(w?.settled ? { record: [w.wins, w.settled, w.pnl] } : {}), combos: w?.n || 0, move: m.f ?? null, won: m.r ?? null, kind: (({ family, name }) => [family, name])(pattern(x.legs)) });
const person = (key, w) => ({ id: code(key), key, ...rate(w) });

/** The bettors worth listing: the sharpest 100, and the top 100 by profit, ROI, wins and stake, so the page can sort by any of them. */
export function topBettors(all) {
  const solid = (p) => p.moves >= 5, ok = all.filter((p) => p.n >= 2), first = (f) => [...ok].filter((p) => f(p) != null).sort((a, b) => f(b) - f(a)).slice(0, 100);
  const sharp = [...ok].sort((a, b) => b.sharp - a.sharp || solid(b) - solid(a) || (solid(a) ? (b.z ?? -9) - (a.z ?? -9) : b.moves - a.moves) || b.risk - a.risk);
  const pnl = (min) => (p) => (p.settled >= min ? p.pnl : null), roi = (min) => (p) => (p.settled >= min ? p.roi : null), keep = new Set([...sharp.slice(0, 100), ...[1, 3, 5, 10].flatMap((n) => [...first(pnl(n)), ...first(roi(n))]), ...first((p) => p.wins || null), ...first((p) => p.risk), ...first((p) => p.n)]);
  return sharp.filter((p) => keep.has(p));
}

/** Full pages for the bettors asked for: [{ ...totals, bets }]. `rows` is the shared list, for bets from before records were kept. */
export function people(keys, recs, rows, state) {
  const s = parse(state, {}), old = {}, whos = Object.fromEntries(Object.entries(s.who || {}).map(([k, v]) => [whoKey(k), v]));
  for (const r of rows || []) { const x = parse(r, null), k = whoKey(x?.who); if (keys.includes(k)) (old[k] ||= []).push(x); }
  return keys.map((k, i) => {
    const rec = parse(recs?.[i], null), w = rec?.w || whos[k]; if (!w) return null;
    const p = person(k, w), by = new Map((old[k] || []).map((x) => [x.id, { ...x, ...(s.marks?.[x.id] || {}) }])); for (const x of rec?.b || []) by.set(x.id, { ...by.get(x.id), ...x });
    return { ...p, bets: [...by.values()].sort((a, b) => b.t - a.t).slice(0, 100).map((x) => showBet(x, x, p)) };
  }).filter(Boolean);
}

/** Saved bets with how they moved and ended. */
function withMarks(rows, state) {
  const marks = parse(state, {}).marks || {}, seen = new Set(); return (rows || []).map((r) => parse(r, null)).filter((x) => x && !seen.has(x.id) && seen.add(x.id)).map((x) => ({ ...x, who: whoKey(x.who), ...(marks[x.id] || {}), d: marks[x.id]?.f }));
}
/** Every recorded combo grouped by what its legs have in common. Results cover everything since `since`; the rest is from the newest 5,000 bets. */
export function patternView([rows, state, pats]) {
  const bets = withMarks(rows, state), p = parse(pats, null), long = p?.t || {};
  const nba = bets.filter((b) => b.lg === "nba"), nfl = bets.filter((b) => b.lg === "nfl"); return { since: p?.since || (bets.length ? Math.min(...bets.map((b) => b.t)) : null), all: patterns(bets, { long: long.all }), nba: patterns(nba, { long: long.nba }), nfl: patterns(nfl, { long: long.nfl }) };
}

/** What the page shows. */
export function view([rows, state, beat], now = Date.now()) {
  const s = parse(state, {}), b = parse(beat, null);
  const ids = {}, all = Object.entries(s.who || {}).map(([w, x]) => (ids[whoKey(w)] = person(whoKey(w), x)));
  const seen = new Set(), bets = (rows || []).map((r) => parse(r, null)).filter((x) => x && !seen.has(x.id) && seen.add(x.id)).reverse().map((x) => { const k = whoKey(x.who); return showBet(x, s.marks?.[x.id] || {}, k ? ids[k] || { id: code(k), key: k, n: 1 } : null); });
  return { recorder: b ? { on: now - b.t < 15 * 60_000, last: b.t, since: b.started, min: b.min, show: b.show, kept: b.kept, named: b.named, moves: b.moves || null } : { on: false, last: null }, bets: bets.filter((x) => x.sharp || x.cost >= (b?.show || 0)).filter((x, i) => x.sharp || i < 700 || /^One player/.test(x.kind[0])),
    bettors: topBettors(all), rule: SHARP };
}
