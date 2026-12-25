// Polymarket US: NBA player-prop markets (public), plus live combo prices through your own API key.
// Same idea as Kalshi: create the combo, ask market makers for quotes (an RFQ), read them, then cancel.
// This file never accepts a quote or places an order. Docs: https://docs.polymarket.us
import crypto from "node:crypto";
import { normName } from "./model.js";

const API = "https://api.polymarket.us", GATEWAY = "https://gateway.polymarket.us";
const STATS = { basketball_player_points: "pts", basketball_player_rebounds: "reb", basketball_player_assists: "ast" };
const WORD = { points: "p", rebounds: "r", assists: "a", threes: "threes", steals: "stl", blocks: "blk" };
/** "basketball_player_rebounds_assists" -> "ra". Anything unfamiliar (quarters, halves) is skipped. */
function statOf(type) {
  if (STATS[type]) return STATS[type];
  const t = /^basketball_player_(.+)$/.exec(type || "")?.[1]?.replace(/three_pointers(_made)?|threes_made|three_pointers|3_pointers(_made)?/, "threes").split("_").filter((w) => w !== "and" && w !== "plus");
  const s = t?.map((w) => WORD[w]);
  if (!s?.length || s.includes(undefined)) return null;
  const id = s.length === 1 ? s[0] : [...s].sort((a, b) => "pra".indexOf(a) - "pra".indexOf(b)).join("");
  return ["ra", "pr", "pa", "pra", "threes", "stl", "blk"].includes(id) ? id : null;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keyId = () => (process.env.POLYMARKET_KEY_ID || "").trim();

export const polymarketConfigured = () => Boolean(keyId() && (process.env.POLYMARKET_SECRET_KEY || "").trim());

/** The secret is a base64 Ed25519 key: 64 bytes (seed + public key) or just the 32-byte seed. */
export function loadPolymarketKey(raw = process.env.POLYMARKET_SECRET_KEY || "") {
  const b = Buffer.from(raw.trim().replace(/^"|"$/g, ""), "base64");
  if (b.length !== 32 && b.length !== 64) throw Object.assign(new Error("POLYMARKET_SECRET_KEY could not be read. Paste the whole Secret Key from polymarket.us/developer."), { auth: true });
  return crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), b.subarray(0, 32)]), format: "der", type: "pkcs8" });
}
/** Signs timestamp + METHOD + path, without the query string. */
export const polymarketSign = (ts, method, path, key) => crypto.sign(null, Buffer.from(`${ts}${method}${path.split("?")[0]}`), key).toString("base64");

/** Runs callers one at a time, at least `ms` apart. */
function pace(ms) {
  let next = 0;
  return async () => { const at = Math.max(Date.now(), next); next = at + ms(); if (at > Date.now()) await sleep(at - Date.now()); };
}
const GAP = () => Number(process.env.POLYMARKET_GAP_MS ?? 1100);
const createSlot = pace(GAP); // combo and RFQ creation share 1 request a second
const readSlot = pace(GAP); // so do RFQ reads

async function call(method, path, body, { fetchImpl, slot }) {
  const key = loadPolymarketKey();
  for (let attempt = 0; ; attempt++) {
    if (slot) await slot();
    const ts = String(Date.now());
    const r = await fetchImpl(API + path, {
      method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15_000),
      headers: { "X-PM-Access-Key": keyId(), "X-PM-Timestamp": ts, "X-PM-Signature": polymarketSign(ts, method, path, key), "Content-Type": "application/json" },
    });
    if (r.status === 429 && attempt < 3) { await sleep(1000 * (attempt + 1)); continue; }
    const text = await r.text();
    let d = {};
    try { d = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
    if (r.status === 401) throw Object.assign(new Error("Polymarket US rejected the API key. Check POLYMARKET_KEY_ID and POLYMARKET_SECRET_KEY in Vercel."), { auth: true });
    if (!r.ok) throw new Error(`Polymarket US: ${String(d.message || d.error || "").slice(0, 200) || "no details"} (HTTP ${r.status})`);
    return d;
  }
}

// Polymarket US shortens some team codes ("ny", "sa", "no"); try the likely spellings in order.
const CODES = { GSW: ["gs", "gsw"], NYK: ["ny", "nyk"], SAS: ["sa", "sas"], NOP: ["no", "nop"], UTA: ["uta", "utah"], WAS: ["was", "wsh"], PHX: ["phx", "pho"], BKN: ["bkn", "brk", "bk"], CHA: ["cha", "cho"] };
export function eventSlugs({ date, away, home }) {
  const c = (t) => CODES[t] || [t.toLowerCase()];
  return c(away).flatMap((a) => c(home).map((h) => `nba-${a}-${h}-${date}`));
}

/** One game's event -> players with their points, rebounds and assists lines that can go in a combo. */
export function propPlayers(event, game) {
  const players = {};
  for (const m of event?.markets || []) {
    const stat = statOf(m.sportsMarketType), name = m.metadata?.playerName || m.title, line = Number(m.line);
    if (!stat || !name || !Number.isInteger(line) || !m.comboEnabled || m.closed || m.active === false) continue;
    const key = normName(name);
    const p = (players[key] ||= { key, name, team: null, code: event.slug, game, lines: { pts: {}, reb: {}, ast: {} } });
    (p.lines[stat] ||= {})[line] = { ticker: m.slug, ...(m.bestBidQuote?.value ? { yb: Number(m.bestBidQuote.value) } : {}), ...(Number(m.bestAskQuote?.value) > 0 ? { nb: +(1 - Number(m.bestAskQuote.value)).toFixed(4) } : {}) };
  }
  return Object.values(players);
}

const events = new Map(); // each game's reply is several MB, so the parsed lines are kept for 5 minutes
async function gamePlayers(game, fetchImpl) {
  const id = `${game.date}|${game.away}|${game.home}`, hit = events.get(id);
  if (hit && Date.now() - hit.t < 300_000) return hit.v;
  for (const slug of eventSlugs(game)) {
    const r = await fetchImpl(`${GATEWAY}/v1/events/slug/${slug}`, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) { if (r.status === 404 || r.status === 400) continue; throw new Error(`Polymarket US markets: HTTP ${r.status}`); }
    const event = (await r.json()).event;
    if (!event?.markets) continue;
    const v = propPlayers(event, game);
    events.set(id, { t: Date.now(), v });
    return v;
  }
  return [];
}
export async function polymarketPlayers(games, { fetchImpl = fetch } = {}) {
  const out = [];
  let i = 0, failed = 0;
  await Promise.all(Array.from({ length: Math.min(3, games.length) }, async () => {
    while (i < games.length) { try { out.push(...await gamePlayers(games[i++], fetchImpl)); } catch { failed++; } }
  }));
  if (failed && failed === games.length) throw new Error("Polymarket US didn't return tonight's markets. Try again in a minute.");
  return out;
}

/** One market's public order book, both sides as bids: an offer to sell Yes at 0.47 is a bid for No at 0.53. */
const toBook = (d) => { const side = (xs, flip) => (xs || []).map((x) => [flip ? +(1 - Number(x.px?.value)).toFixed(4) : Number(x.px?.value), Number(x.qty)]); return { over: side(d.bids), under: side(d.offers, true) }; };
export async function polymarketBook(slug, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl(`${GATEWAY}/v1/markets/${encodeURIComponent(slug)}/book`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw Object.assign(new Error(`Polymarket US book: HTTP ${r.status}`), { status: r.status });
  return toBook((await r.json()).marketData || {});
}
/** Reads many books over one connection (read-only, 100 markets a request). The public book page blocks an address after a few quick reads. */
function streamBooks(slugs, { Socket, wait }) {
  return new Promise((done, fail) => {
    const path = "/v1/ws/markets", ts = String(Date.now()), left = new Set(slugs), out = {}; let over = false, why = "no answer";
    const ws = new Socket(API.replace("https", "wss") + path, { headers: { "X-PM-Access-Key": keyId(), "X-PM-Timestamp": ts, "X-PM-Signature": polymarketSign(ts, "GET", path, loadPolymarketKey()) } });
    const end = () => { if (over) return; over = true; clearTimeout(timer); try { ws.close(); } catch { /* already closed */ } Object.keys(out).length ? done(out) : fail(new Error("Polymarket US stream: " + why)); };
    const timer = setTimeout(end, wait);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => { for (let i = 0; i < slugs.length; i += 100) ws.send(JSON.stringify({ subscribe: { requestId: `b${i}`, subscriptionType: "SUBSCRIPTION_TYPE_MARKET_DATA", marketSlugs: slugs.slice(i, i + 100) } })); };
    ws.onmessage = (e) => {
      let d; try { d = JSON.parse(typeof e.data === "string" ? e.data : Buffer.from(e.data).toString()); } catch { return; }
      if (d.error) why = "refused";
      const m = d.marketData; if (!m?.marketSlug) return;
      out[m.marketSlug] = toBook(m.state && !/_OPEN$/.test(m.state) ? {} : m); left.delete(m.marketSlug); if (!left.size) end();
    };
    ws.onerror = () => { why = "connection failed"; end(); }; ws.onclose = end;
  });
}
/** { slug: book } for as many as could be read. `mem` remembers each one for `ttl`. */
export async function polymarketBooks(slugs, { fetchImpl = fetch, mem = {}, ttl = 0, keep = 0, Socket = globalThis.WebSocket, wait = 6000, note = {} } = {}) {
  const out = {}, need = []; let got = {};
  for (const s of slugs) { const h = mem["pb|" + s]; if (h && Date.now() - h.t < ttl) out[s] = h.v; else need.push(s); }
  if (!need.length) return out;
  try { if (!Socket || !polymarketConfigured()) throw new Error("no stream"); got = await streamBooks(need, { Socket, wait }); note.how = "stream"; }
  catch (e) { // without the stream, read what the public page allows and stop as soon as it says no
    note.how = e.message; let stop = false; const q = [...need];
    await Promise.all(Array.from({ length: 4 }, async () => { while (q.length && !stop) { const s = q.shift(); try { got[s] = await polymarketBook(s, { fetchImpl }); } catch (x) { if (x.status === 429) stop = true; } } }));
  }
  for (const s of need) { const h = mem["pb|" + s]; if (!got[s] && h && Date.now() - h.t < keep) out[s] = h.v; } // a missed read isn't an empty book
  for (const [s, v] of Object.entries(got)) { mem["pb|" + s] = { t: Date.now(), v }; out[s] = v; }
  return out;
}

/** Lowest price a market maker will sell the combo at. buyPrice is what the person asking would pay. */
export function bestBuy(quotes) {
  const ps = quotes.filter((q) => q.status === "QUOTE_STATUS_ACTIVE").map((q) => Number(q.buyPrice)).filter((p) => p > 0 && p < 1);
  return ps.length ? { price: Math.min(...ps), makers: ps.length } : null;
}

let reading = null; // one read returns the quotes for every open request, so parallel players share it
const myQuotes = (o) => (reading ||= call("GET", "/v1/rfqs/quotes?rfqUserFilter=USER_FILTER_SELF&status=QUOTE_STATUS_ACTIVE&limit=100", null, { ...o, slot: readSlot }).then((d) => d.quotes || []).finally(() => { reading = null; }));

const combos = new Map(); // legs -> combo symbol (Polymarket US allows 1,000 new combos a week)
export async function polymarketQuote(legs, { fetchImpl = fetch, wait = 7000, dollars = Number(process.env.POLYMARKET_QUOTE_DOLLARS) || 10 } = {}) {
  const id = legs.map((l) => l.ticker).join("|"), o = { fetchImpl };
  let symbol = combos.get(id);
  if (!symbol) {
    let { combo } = await call("POST", "/v1/combos", { legs: legs.map((l) => ({ symbol: l.ticker, side: "SIDE_BUY" })) }, { ...o, slot: createSlot });
    symbol = combo?.id;
    if (!symbol) throw new Error("Polymarket US didn't return a combo");
    for (let i = 0; i < 4 && combo?.state && combo.state !== "INSTRUMENT_STATE_OPEN"; i++) {
      await sleep(GAP());
      combo = (await call("GET", `/v1/combos?symbol=${encodeURIComponent(symbol)}`, null, o)).combos?.[0];
    }
    combos.set(id, symbol);
  }
  const { rfqId } = await call("POST", "/v1/rfqs", { symbol, restRemainder: false, cashOrderQty: dollars.toFixed(2) }, { ...o, slot: createSlot });
  let best = null;
  try {
    const end = Date.now() + wait;
    for (let polls = 1; Date.now() < end; polls++) {
      best = bestBuy((await myQuotes(o)).filter((q) => q.rfqId === rfqId)) || best;
      if (best?.makers >= 3 && polls >= 2) break;
      await sleep(Math.min(300, GAP()));
    }
  } finally {
    await call("DELETE", `/v1/rfqs/${encodeURIComponent(rfqId)}`, null, o).catch(() => {});
  }
  return { price: best?.price ?? null, makers: best?.makers ?? 0, ticker: symbol };
}

/** Same form as the links shared from the Polymarket US app: /combos/ plus the combo symbol. */
export const polymarketComboUrl = (symbol) => (/^[a-z]+-[\w-]+$/i.test(symbol || "") ? `https://polymarket.us/combos/${symbol}` : null);
export const polymarketGameUrl = (p) => `https://polymarket.us/event/${p.code}`;
