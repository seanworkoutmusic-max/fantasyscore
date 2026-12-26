// BetMGM scanner: a player's double-double or triple-double plus the safest total BetMGM posts for his team, as one parlay.
// Compares BetMGM's own price for it with fair odds from the exchanges and other books, then with live Novig and Kalshi quotes for the same two legs.
import { normName } from "./model.js";
import { seriesMarkets, groupPlayers, parseGameCode, teamCode, comboQuote, kalshiComboUrl, kalshiConfigured } from "./kalshi.js";
import { novigDD, novigProps, novigGet, listOf, loadKey, novigParlay, novigParlayUrl } from "./novig.js";
import { oneSidedVig, median } from "./outliers.js";
import { gameKey, sgpPrice } from "./sgp.js";
import { players as espnPlayers } from "./espn.js";

export const MGM_COMBOS = { td: { market: "Player Triple Double", series: "KXNBA3D", min: 0.01 }, dd: { market: "Player Double Double", series: "KXNBA2D", min: 0.06 } };
const OTHERS = ["draftkings", "fanduel", "fanatics", "caesars", "hard-rock", "betrivers", "thescore"];
const IDEAL = 0.9; // about -900. BetMGM's safest team total is often only around -500, so this takes the closest one.
const NEAR = 4; // an exchange total up to this many points harder still counts as the same bet
const MAX_ROWS = 45, NOVIG_ROWS = 25, KALSHI_ROWS = 12; // Kalshi limits how many new combos an account can create
const LIMIT_MS = 240_000, HOURS = 3 * 3600_000;
const etDate = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const implied = (a) => { const n = Number(String(a).replace("+", "")); return !n ? null : n > 0 ? 100 / (n + 100) : -n / (-n + 100); };
const toAm = (p) => (p >= 0.5 ? Math.round((-100 * p) / (1 - p)) : Math.round((100 * (1 - p)) / p));
const dec = (o) => (o > 0 ? 1 + o / 100 : 1 + 100 / -o);

/** One feed -> { gameKey: { start, players: { key: { name, team, p, sgp, legs } }, totals: { CHI: { 100.5: { p, under, sgp } } } } } */
export function parseMgm(d, market, now = Date.now()) {
  const games = {};
  for (const e of d.events || []) {
    if (e.live || !(Date.parse(e.date) > now)) continue;
    const away = teamCode(e.teams?.away?.name), home = teamCode(e.teams?.home?.name); if (!away || !home) continue;
    const g = (games[gameKey(etDate(e.date), away, home)] ||= { start: e.date, players: {}, totals: {} });
    for (const o of e.odds || []) {
      const s = o.selection || {}, p = implied(o.price);
      if (!p) continue;
      if (o.market === "Team Total Points") {
        const t = teamCode(s.name); if (t !== away && t !== home || s.line == null) continue;
        const x = ((g.totals[t] ||= {})[Number(s.line)] ||= {});
        if (s.side === "Over") Object.assign(x, { p, sgp: o.sgp }); else if (s.side === "Under") x.under = p;
        continue;
      }
      const name = o.player?.name; if (!name) continue;
      const pl = (g.players[normName(name)] ||= { name, team: teamCode(o.player.team?.name), legs: {} });
      if (o.market === market && /^(yes|over)$/i.test(s.side || "")) Object.assign(pl, { p, sgp: o.sgp });
      const stat = { "Player Points": "pts", "Player Rebounds": "reb", "Player Assists": "ast" }[o.market];
      if (stat && s.side === "Over" && Number(s.line) === 9.5 && o.sgp) pl.legs[stat] = o.sgp;
    }
  }
  return games;
}

/** The team's Over closest to -900, or null if nothing safer than about -300 is posted. */
export function safeTotal(lines) {
  const xs = Object.entries(lines || {}).map(([l, x]) => ({ line: Number(l), ...x })).filter((x) => x.sgp && x.p >= 0.75);
  xs.sort((a, b) => Math.abs(a.p - IDEAL) - Math.abs(b.p - IDEAL));
  const t = xs[0]; if (!t) return null;
  return { ...t, odds: toAm(t.p), fair: t.under ? t.p / (t.p + t.under) : t.p * 0.95 };
}

/** Middle of a two-sided exchange market, or null when it's too wide to mean anything. */
export function mid(bid, ask) {
  if (!(bid > 0) || !(ask < 1) || !(ask > bid)) return null;
  const m = (bid + ask) / 2;
  return ask - bid <= Math.max(0.03, m * 0.35) ? m : null;
}

/** An exchange's total: the same line, or the next harder one within a few points. */
export function nearTotal(lines, line) {
  const l = Object.keys(lines || {}).map(Number).filter((x) => x >= line && x <= line + NEAR).sort((a, b) => a - b)[0];
  return l == null ? null : { line: l, ...lines[l] };
}

/** { props: { "game|player": {...} }, totals: { "game|TEAM": { 100.5: {...} } } } from Kalshi's public markets. */
export function kalshiSide(props, totals) {
  const out = { props: {}, totals: {} };
  for (const p of groupPlayers({ td: props })) { const x = p.lines.td[1]; if (x) out.props[`${gameKey(p.game.date, p.game.away, p.game.home)}|${p.key}`] = { ...x, fair: mid(x.yb, x.nb ? 1 - x.nb : null) }; }
  for (const m of totals) {
    const [, code, tail] = String(m.ticker).split("-"), g = parseGameCode(code), t = /^([A-Z]{3})\d/.exec(tail || "")?.[1], s = m.floor_strike;
    if (!g || !t || s == null) continue;
    (out.totals[`${gameKey(g.date, g.away, g.home)}|${t}`] ||= {})[Math.floor(Number(s)) + 0.5] = { ticker: m.ticker, event: m.event_ticker || `${String(m.ticker).split("-").slice(0, 2).join("-")}` };
  }
  return out;
}

async function novigSide(combo, fetchImpl) {
  const out = { props: [], totals: {} };
  const totals = (async () => {
    let after = null, pages = 0; const key = loadKey();
    do {
      const d = await novigGet("/v3/catalog/markets", { league: "NBA", marketType: "TEAM_TOTAL", limit: 1000, after }, { fetchImpl, key });
      for (const m of listOf(d)) {
        const t = teamCode(String(m.description || "").replace(/\s+\d[\d.]*\s.*$/, "")), over = (m.outcomes || []).find((o) => /^over/i.test(o.side || o.name || ""));
        if (!t || !over?.outcomeId || !(Number(m.strike) > 0) || (m.status && !/OPEN/i.test(m.status))) continue;
        ((out.totals[`${etDate(Number(m.startsTs))}|${t}`] ||= {}))[Number(m.strike)] = { outcome: over.outcomeId };
      }
      after = d?.next || d?.cursor?.next || null;
    } while (after && ++pages < 5);
  })();
  const props = combo === "dd"
    ? novigDD({ fetchImpl }).then((d) => d.players.map((p) => ({ key: normName(p.player), start: Number(p.event.start) || Date.parse(p.event.start), outcome: p.outcome, fair: mid(p.bid, p.ask) })))
    : novigProps({ fetchImpl }).then((ls) => ls.filter((l) => l.stat === "td").map((l) => ({ key: l.key, start: l.start, outcome: l.leg.outcomeId, fair: mid(l.leg.bids.over?.[0], l.leg.ask) })));
  const [p] = await Promise.all([props, totals]);
  out.props = p;
  return out;
}

/** Players with a BetMGM price path and a fair chance from someone else. */
export function buildMgmRows(mgm, others, kal, nov, combo) {
  const rows = [];
  for (const [gk, g] of Object.entries(mgm)) for (const [key, p] of Object.entries(g.players)) {
    const [date, away, home] = gk.split("|"), total = safeTotal(g.totals[p.team]);
    const legs = p.sgp ? [p.sgp] : combo === "td" && ["pts", "reb", "ast"].every((s) => p.legs[s]) ? ["pts", "reb", "ast"].map((s) => p.legs[s]) : null;
    if (!total || !legs) continue;
    const k = kal.props[`${gk}|${key}`], n = nov.props.find((x) => x.key === key && Math.abs(x.start - Date.parse(g.start)) < HOURS);
    const books = others.map((b) => b[gk]?.players[key]?.p).filter(Boolean).map((x) => x / (1 + oneSidedVig(x)));
    const said = [k?.fair, n?.fair, ...(books.length ? [median(books)] : [])].filter(Boolean);
    if (!said.length) continue;
    const fair = said.reduce((a, b) => a + b, 0) / said.length, kt = nearTotal(kal.totals[`${gk}|${p.team}`], total.line), nt = nearTotal(nov.totals[`${date}|${p.team}`], total.line);
    rows.push({ id: `${gk}|${key}`, key, player: p.name, team: p.team, game: { date, away, home, start: g.start }, total, legs, alone: p.sgp ? toAm(p.p) : null, prop_fair: fair, fair: fair * total.fair, n: said.length + Math.max(0, books.length - 1),
      kalshi: k?.ticker && kt ? { legs: [k, kt], line: kt.line } : null, novig: n?.outcome && nt ? { ids: [n.outcome, nt.outcome], line: nt.line } : null });
  }
  // The ones BetMGM already prices well on their own go first.
  return rows.filter((r) => r.prop_fair >= MGM_COMBOS[combo].min).sort((a, b) => (b.alone ? dec(b.alone) * b.prop_fair : 0) - (a.alone ? dec(a.alone) * a.prop_fair : 0) || b.fair - a.fair);
}

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

export async function runMgm(emit, { combo = "td", fetchImpl = fetch, espn = espnPlayers, quoteOpts = {}, limitMs = LIMIT_MS } = {}) {
  const deadline = Date.now() + limitMs, C = MGM_COMBOS[combo], key = (process.env.ODDSBLAZE_API_KEY || "").trim(), status = {};
  if (!key) throw new Error("ODDSBLAZE_API_KEY is not set in Vercel");
  const feed = async (book, market) => {
    let r; try { r = await fetchImpl(`https://odds.oddsblaze.com/?${new URLSearchParams({ key, sportsbook: book, league: "nba", market, live: "false" })}`, { signal: AbortSignal.timeout(25_000) }); } catch { throw new Error("no response"); } // the error text could hold the key
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return parseMgm(await r.json(), C.market);
  };
  const soft = (name, p, empty, count) => p.then((v) => { status[name] = count(v); return v; }, (e) => { status[name] = String(e.message).replaceAll(key, "***").slice(0, 120); return empty; });
  const size = (o) => Object.keys(o).length;
  const [mgm, others, kal, nov, faces] = await Promise.all([
    feed("betmgm", `${C.market},Team Total Points${combo === "td" ? ",Player Points,Player Rebounds,Player Assists" : ""}`).catch((e) => { throw new Error(`BetMGM's odds didn't load (${e.message})`); }),
    Promise.all(OTHERS.map((b) => feed(b, C.market).catch(() => ({})))),
    soft("kalshi", Promise.all([seriesMarkets(C.series, fetchImpl), seriesMarkets("KXNBATEAMTOTAL", fetchImpl)]).then(([p, t]) => kalshiSide(p, t)), { props: {}, totals: {} }, (v) => ({ props: size(v.props), totals: size(v.totals) })),
    soft("novig", novigSide(combo, fetchImpl), { props: [], totals: {} }, (v) => ({ props: v.props.length, totals: size(v.totals) })),
    espn([], "nba").catch(() => ({}))]);
  const all = buildMgmRows(mgm, others, kal, nov, combo), rows = all.slice(0, MAX_ROWS), canKalshi = kalshiConfigured();
  emit({ type: "rows", venue: "betmgm", combo, left_out: all.length - rows.length, updated_at: new Date().toISOString(), status,
    rows: rows.map((r) => ({ id: r.id, player: faces[r.key]?.name || r.player, team: r.team, photo: faces[r.key]?.photo || null, game: r.game, total: { line: r.total.line, odds: r.total.odds }, alone: r.alone, prop_fair: +r.prop_fair.toFixed(4), fair: +r.fair.toFixed(4), n: r.n, books: ["betmgm", ...(r.novig ? ["novig"] : []), ...(r.kalshi && canKalshi ? ["kalshi"] : [])] })) });

  await pool(rows, 8, async (r) => {
    const v = await sgpPrice("betmgm", [...r.legs, r.total.sgp], { fetchImpl, deadline });
    r.odds = v.odds ?? null;
    emit({ type: "price", id: r.id, book: "betmgm", odds: r.odds, link: v.link || undefined, why: v.late ? "Ran out of time. Press Refresh." : v.none ? "BetMGM won't combine these" : v.error });
  });
  // Live exchange quotes for the best ones.
  const best = rows.filter((r) => r.odds != null).sort((a, b) => dec(b.odds) * b.fair - dec(a.odds) * a.fair), q = (book, r, x) => emit({ type: "price", id: r.id, book, ...x });
  const side = async (book, has, max, width, fn) => {
    const want = best.filter((r) => r[book]).slice(0, max), set = new Set(want);
    if (has) for (const r of rows) if (r[book] && !set.has(r)) q(book, r, { odds: null, why: `Only the top ${max} get a live quote` });
    if (has) await pool(want, width, async (r) => { try { q(book, r, Date.now() > deadline ? { odds: null, why: "Ran out of time" } : await fn(r)); } catch (e) { q(book, r, { odds: null, why: String(e.message).slice(0, 140) }); } });
  };
  const line = (r, x) => (x.line !== r.total.line ? { line: x.line } : {});
  await Promise.all([
    side("novig", true, NOVIG_ROWS, 3, async (r) => { const v = await novigParlay(r.novig.ids, { fetchImpl }); return v.price ? { odds: toAm(v.price), link: novigParlayUrl(r.novig.ids), ...line(r, r.novig) } : { odds: null, why: v.why }; }),
    side("kalshi", canKalshi, KALSHI_ROWS, 4, async (r) => { const v = await comboQuote(r.kalshi.legs, { fetchImpl, ...quoteOpts }); return v.price ? { odds: toAm(v.price), link: kalshiComboUrl(v.ticker, r.game), ...line(r, r.kalshi) } : { odds: null, why: "No market maker quoted this combo" }; }),
  ]);
  emit({ type: "done", updated_at: new Date().toISOString() });
}
