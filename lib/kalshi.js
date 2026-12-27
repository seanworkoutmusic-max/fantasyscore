// Kalshi: public NBA prop markets, plus live combo prices through your own API key.
// A Kalshi combo has no standing price: you create the combo market, ask market makers for a quote (an RFQ),
// read the replies, then cancel. This file never accepts a quote or places an order.
import crypto from "node:crypto";
import { normName } from "./model.js";

const HOST = () => (process.env.KALSHI_HOST || "https://api.elections.kalshi.com").replace(/\/+$/, "");
const ROOT = "/trade-api/v2";
const COLLECTION = () => process.env.KALSHI_COMBO_COLLECTION || "KXMVECROSSCATEGORY-R";
const SERIES = { pts: "KXNBAPTS", reb: "KXNBAREB", ast: "KXNBAAST" };
export const ALL_SERIES = { ...SERIES, ra: "KXNBARA", pr: "KXNBAPR", pa: "KXNBAPA", pra: "KXNBAPRA", threes: "KXNBA3PT", stl: "KXNBASTL", blk: "KXNBABLK", td: "KXNBA3D" };
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (x) => (x == null || x === "" ? null : Number(x));

export const kalshiConfigured = () => Boolean((process.env.KALSHI_API_KEY_ID || "").trim() && (process.env.KALSHI_PRIVATE_KEY || "").trim());

/** Accepts the key as pasted into Vercel: PEM with real newlines, "\n" escapes, or just the base64 body. */
export function loadKalshiKey(raw = process.env.KALSHI_PRIVATE_KEY || "") {
  const s = raw.trim().replace(/^"|"$/g, "").replace(/\\n/g, "\n");
  try {
    if (s.includes("BEGIN")) return crypto.createPrivateKey(s);
    const der = Buffer.from(s.replace(/\s+/g, ""), "base64");
    try { return crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" }); }
    catch { return crypto.createPrivateKey({ key: der, format: "der", type: "pkcs1" }); }
  } catch { throw new Error("KALSHI_PRIVATE_KEY could not be read. Paste the whole key file, including the BEGIN and END lines."); }
}

/** Signs timestamp + METHOD + path (no query string). Ed25519 or RSA-PSS, depending on the key. */
export function kalshiSign(ts, method, path, key) {
  const msg = Buffer.from(`${ts}${method}${path.split("?")[0]}`);
  const sig = key.asymmetricKeyType === "ed25519" ? crypto.sign(null, msg, key)
    : crypto.sign("sha256", msg, { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST });
  return sig.toString("base64");
}

async function call(method, path, body, fetchImpl) {
  const key = loadKalshiKey();
  for (let attempt = 0; ; attempt++) {
    const ts = String(Date.now());
    const r = await fetchImpl(`${HOST()}${ROOT}${path}`, {
      method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000),
      headers: { "KALSHI-ACCESS-KEY": process.env.KALSHI_API_KEY_ID.trim(), "KALSHI-ACCESS-TIMESTAMP": ts, "KALSHI-ACCESS-SIGNATURE": kalshiSign(ts, method, ROOT + path, key), "Content-Type": "application/json" },
    });
    if (r.status === 429 && attempt < 3) { await sleep(1000 * (attempt + 1)); continue; }
    const text = await r.text();
    let d = {};
    try { d = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
    if (r.status === 401) throw Object.assign(new Error("Kalshi rejected the API key. Check KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY in Vercel."), { auth: true });
    if (!r.ok) throw new Error(`Kalshi: ${d.error?.message || d.message || "HTTP " + r.status}`);
    return d;
  }
}

export const kalshiGet = (path, { fetchImpl = fetch } = {}) => call("GET", path, null, fetchImpl);

/** "26DEC23SASBKN" -> { date: "2026-12-23", away: "SAS", home: "BKN" } */
export function parseGameCode(code) {
  const m = /^(\d{2})([A-Z]{3})(\d{2})([A-Z]{3})([A-Z]{3})$/.exec(code || "");
  const mon = m ? MONTHS.indexOf(m[2]) + 1 : 0;
  return mon ? { date: `20${m[1]}-${String(mon).padStart(2, "0")}-${m[3]}`, away: m[4], home: m[5] } : null;
}

export async function seriesMarkets(series, fetchImpl, event) {
  const out = [];
  let cursor = "";
  for (let page = 0; page < 10; page++) {
    const qs = new URLSearchParams({ ...(event ? { event_ticker: event } : { series_ticker: series }), status: "open", limit: "1000" });
    if (cursor) qs.set("cursor", cursor);
    let r;
    for (let attempt = 0; attempt < 4; attempt++) {
      r = await fetchImpl(`${HOST()}${ROOT}/markets?${qs}`, { signal: AbortSignal.timeout(20_000) });
      if (r.status !== 429) break;
      await sleep(1000 * (attempt + 1));
    }
    if (!r.ok) throw new Error(`Kalshi markets: HTTP ${r.status}`);
    const d = await r.json();
    out.push(...(d.markets || []));
    cursor = d.cursor;
    if (!cursor) break;
  }
  return out;
}

/** Raw markets by stat -> players: { key, name, team, game, lines: { pts: { 10: ticker }, reb, ast } } */
export function groupPlayers(byStat) {
  const players = {};
  for (const [stat, markets] of Object.entries(byStat)) {
    for (const m of markets) {
      const parts = String(m.ticker).split("-");
      const game = parts.length > (stat === "td" ? 2 : 3) ? parseGameCode(parts[1]) : null;
      const strike = num(m.floor_strike);
      const threshold = stat === "td" ? 1 : strike != null ? Math.floor(strike + 0.5) : Number(parts[parts.length - 1]);
      const name = String(m.yes_sub_title || m.title || "").split(":")[0].trim();
      if (!game || !name || !Number.isFinite(threshold)) continue;
      const key = normName(name);
      const p = (players[`${parts[1]}|${key}`] ||= { key, name, team: parts[2].slice(0, 3), code: parts[1], game, lines: { pts: {}, reb: {}, ast: {} } });
      (p.lines[stat] ||= {})[threshold] = { ticker: m.ticker, event: m.event_ticker || parts.slice(0, 2).join("-"), ...(m.yes_bid_dollars != null ? { yb: num(m.yes_bid_dollars), nb: num(m.no_bid_dollars) } : {}) };
    }
  }
  return Object.values(players);
}

export async function kalshiPlayers({ fetchImpl = fetch, all = false } = {}) {
  const series = all ? ALL_SERIES : SERIES, stats = Object.keys(series);
  // The extra stats are optional: a series Kalshi doesn't have just stays empty.
  const res = await Promise.all(stats.map((s) => { const m = seriesMarkets(series[s], fetchImpl); return SERIES[s] ? m : m.catch(() => []); }));
  return groupPlayers(Object.fromEntries(stats.map((s, i) => [s, res[i]])));
}

/** Full order books, 100 markets at a time: { ticker: { over: [[price, contracts]], under } }. Kalshi lists bids only. */
export async function kalshiBooks(tickers, { fetchImpl = fetch } = {}) {
  const out = {}, side = (xs) => (xs || []).map(([p, c]) => [Number(p), Number(c)]).filter(([p, c]) => p > 0 && c > 0);
  for (let i = 0; i < tickers.length; i += 100) {
    const path = `/markets/orderbooks?${tickers.slice(i, i + 100).map((t) => "tickers=" + encodeURIComponent(t)).join("&")}`;
    for (const o of (await call("GET", path, null, fetchImpl)).orderbooks || []) out[o.ticker] = { over: side(o.orderbook_fp?.yes_dollars), under: side(o.orderbook_fp?.no_dollars) };
  }
  return out;
}

/** What one Yes contract costs right now on a single market. */
export async function kalshiCandles(ticker, { start, end, fetchImpl = fetch }) {
  const sec = (ms) => Math.floor(ms / 1000);
  return (await call("GET", `/series/${ticker.split("-")[0]}/markets/${ticker}/candlesticks?start_ts=${sec(start)}&end_ts=${sec(end)}&period_interval=1`, null, fetchImpl)).candlesticks || [];
}
export async function kalshiMarketAsk(ticker, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl(`${HOST()}${ROOT}/markets/${encodeURIComponent(ticker)}`, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`Kalshi: HTTP ${r.status}`);
  return num((await r.json()).market?.yes_ask_dollars);
}

/** Every "N+ points" combo this player has with 10+ of each stat in `tens`, lowest points line (10 or more) first. */
const pointsPlus = (tens) => (p) => {
  const { pts } = p.lines;
  if (!pts || !tens.every((s) => p.lines[s]?.[10])) return [];
  return Object.keys(pts).map(Number).filter((t) => t >= 10).sort((a, b) => a - b)
    .map((t) => [["pts", t, pts[t]], ...tens.map((s) => [s, 10, p.lines[s][10]])].map(([stat, threshold, m]) => ({ stat, threshold, ...m })));
};
export const tripleDoubleOptions = pointsPlus(["reb", "ast"]);

const rebAst = (n) => (p) => (p.lines.reb[n] && p.lines.ast[n] ? [[{ stat: "reb", threshold: n, ...p.lines.reb[n] }, { stat: "ast", threshold: n, ...p.lines.ast[n] }]] : []);
/** Combos the scanners can look for: player -> list of leg sets, preferred one first. */
export const COMBOS = { td: tripleDoubleOptions, pr10: pointsPlus(["reb"]), ra6: rebAst(6), ra4: rebAst(4) };

/** Best price to buy Yes from a list of quotes. A maker's No bid of 0.95 means you can buy Yes at 0.05. */
export function bestQuote(quotes) {
  const open = quotes.filter((q) => q.status === "open" && num(q.no_bid_dollars) > 0 && num(q.no_bid_dollars) < 1);
  if (!open.length) return null;
  return { price: +(1 - Math.max(...open.map((q) => num(q.no_bid_dollars)))).toFixed(4), makers: open.length };
}

const comboTickers = new Map(); // legs -> combo market ticker (Kalshi caps how many combos you can create per week)

/** Live price to buy Yes on a combo: { price, makers, ticker }, or price null when no market maker answers. */
export async function comboQuote(legs, { fetchImpl = fetch, wait = 6000, poll = 1000, dollars = Number(process.env.KALSHI_QUOTE_DOLLARS) || 10 } = {}) {
  const id = legs.map((l) => l.ticker).join("|");
  let ticker = comboTickers.get(id);
  if (!ticker) {
    ticker = (await call("POST", `/multivariate_event_collections/${COLLECTION()}`,
      { selected_markets: legs.map((l) => ({ market_ticker: l.ticker, event_ticker: l.event, side: "yes" })) }, fetchImpl)).market_ticker;
    comboTickers.set(id, ticker);
  }
  const rfq = await call("POST", "/communications/rfqs", { market_ticker: ticker, target_cost_dollars: dollars.toFixed(2), rest_remainder: false, replace_existing: true }, fetchImpl);
  let best = null;
  try {
    const end = Date.now() + wait;
    for (let polls = 1; Date.now() < end; polls++) {
      await sleep(poll);
      best = bestQuote((await call("GET", `/communications/quotes?rfq_id=${encodeURIComponent(rfq.id)}&rfq_user_filter=self`, null, fetchImpl)).quotes || []);
      if (best?.makers >= 3 && polls >= 2) break;
    }
  } finally {
    await call("DELETE", `/communications/rfqs/${encodeURIComponent(rfq.id)}`, null, fetchImpl).catch(() => {});
  }
  return { price: best?.price ?? null, makers: best?.makers ?? 0, ticker };
}

export const NICK = { ATL: "hawks", BOS: "celtics", BKN: "nets", CHA: "hornets", CHI: "bulls", CLE: "cavaliers", DAL: "mavericks", DEN: "nuggets", DET: "pistons", GSW: "warriors",
  HOU: "rockets", IND: "pacers", LAC: "clippers", LAL: "lakers", MEM: "grizzlies", MIA: "heat", MIL: "bucks", MIN: "timberwolves", NOP: "pelicans", NYK: "knicks",
  OKC: "thunder", ORL: "magic", PHI: "76ers", PHX: "suns", POR: "trail-blazers", SAC: "kings", SAS: "spurs", TOR: "raptors", UTA: "jazz", WAS: "wizards" };
const CITY = { LAC: "la", LAL: "la", GSW: "gs", SAS: "sa", NYK: "ny" };
/** OddsBlaze's "San Antonio Spurs" -> Kalshi's "SAS" */
export const teamCode = (full) => Object.keys(NICK).find((t) => String(full || "").toLowerCase().replace(/ /g, "-").endsWith("-" + NICK[t])) || null;
export function kalshiGameUrl({ away, home }) {
  const slug = (t) => `${CITY[t] || t.toLowerCase()}-${NICK[t]}`;
  return NICK[away] && NICK[home] ? `https://kalshi.com/combos/games/${slug(away)}-at-${slug(home)}/props` : "https://kalshi.com/combos/basketball/nba";
}

const PLACE = { ATL: "atlanta", BOS: "boston", BKN: "brooklyn", CHA: "charlotte", CHI: "chicago", CLE: "cleveland", DAL: "dallas", DEN: "denver", DET: "detroit", GSW: "golden-state",
  HOU: "houston", IND: "indiana", LAC: "los-angeles-c", LAL: "los-angeles-l", MEM: "memphis", MIA: "miami", MIL: "milwaukee", MIN: "minnesota", NOP: "new-orleans", NYK: "new-york",
  OKC: "oklahoma-city", ORL: "orlando", PHI: "philadelphia", PHX: "phoenix", POR: "portland", SAC: "sacramento", SAS: "san-antonio", TOR: "toronto", UTA: "utah", WAS: "washington" };
/** Link that opens one exact combo, in the same form as Kalshi's own share links. The event ticker is the market ticker minus its last part. */
export function kalshiComboUrl(ticker, { away, home }) {
  const m = /^((KXMVE[A-Z0-9]+)-[A-Z0-9]+)-[A-Z0-9]+$/.exec(ticker || "");
  if (!m) return null;
  return `https://kalshi.com/markets/${m[2].toLowerCase()}/${PLACE[away] || away.toLowerCase()}-vs-${PLACE[home] || home.toLowerCase()}/${m[1]}?marketTicker=${ticker}`;
}
