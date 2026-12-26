// Novig exchange: signed REST client (NOVIG-V3) and NBA double-double prices.
// Docs: https://docs.novig.com (catalog, signing). Env: NOVIG_KEY_ID + NOVIG_PRIVATE_KEY (the .pem from Novig).
import crypto from "node:crypto";
import { normName } from "./model.js";

export const HOST = () => (process.env.NOVIG_HOST || "https://api.novig.com").replace(/\/+$/, "");
const EMPTY_SHA = crypto.createHash("sha256").update("").digest("hex");

/** Percent-encode keeping only A-Z a-z 0-9 - . _ ~ (uppercase %XX for everything else). */
export const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const dec = (s) => { try { return decodeURIComponent(s); } catch { return s; } }; // a bare "+" stays "+"

/** Canonical query: decode, re-encode, sort by name then value, join with &. */
export function canonicalQuery(q) {
  if (!q) return "";
  return q.replace(/^\?/, "").split("&").filter(Boolean).map((pair) => {
    const i = pair.indexOf("=");
    const [k, v] = i < 0 ? [pair, ""] : [pair.slice(0, i), pair.slice(i + 1)];
    return [enc(dec(k)), enc(dec(v))];
  }).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`).join("&");
}

export function stringToSign({ ts, method, path, query = "", body = "" }) {
  const hash = body ? crypto.createHash("sha256").update(body).digest("hex") : EMPTY_SHA;
  return ["NOVIG-V3", String(ts), method.toUpperCase(), path, canonicalQuery(query), hash].join("\n");
}

/** Accepts the PEM as pasted into Vercel (real newlines, "\n" escapes, or base64 of the PEM/DER). */
export function loadKey(raw = process.env.NOVIG_PRIVATE_KEY || "") {
  let s = raw.trim().replace(/\\n/g, "\n");
  if (!s) throw new Error("NOVIG_PRIVATE_KEY is not set");
  if (!s.includes("BEGIN")) {
    const b = Buffer.from(s, "base64");
    const txt = b.toString("utf8");
    if (txt.includes("BEGIN")) s = txt;
    else return crypto.createPrivateKey({ key: b, format: "der", type: "pkcs8" });
  }
  return crypto.createPrivateKey(s);
}

export function sign(text, key) {
  const data = Buffer.from(text, "utf8");
  const sig = key.asymmetricKeyType === "ed25519" ? crypto.sign(null, data, key)
    : crypto.sign("sha256", data, { key, dsaEncoding: "der" }); // P-256: DER, not raw r||s
  return sig.toString("base64");
}

/** Signed GET. params is an object; the query is sent in canonical form so it signs exactly as sent. */
export async function novigGet(path, params = {}, { fetchImpl = fetch, key, keyId = (process.env.NOVIG_KEY_ID || "").trim(), now = Date.now } = {}) {
  if (!keyId) throw new Error("NOVIG_KEY_ID is not set");
  key ||= loadKey();
  const query = canonicalQuery(Object.entries(params).filter(([, v]) => v != null && v !== "").map(([k, v]) => `${enc(k)}=${enc(String(v))}`).join("&"));
  const ts = now();
  const headers = { "Novig-Key-Id": keyId, "Novig-Timestamp": String(ts), "Novig-Signature": sign(stringToSign({ ts, method: "GET", path, query }), key), Accept: "application/json" };
  const r = await fetchImpl(`${HOST()}${path}${query ? "?" + query : ""}`, { headers });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Novig ${path}: ${d.message || d.error || "HTTP " + r.status}`);
  return d;
}

// ---- response helpers (tolerant of list shapes: array, {data}, {items}, {markets}, {events}) ----
export const listOf = (d) => (Array.isArray(d) ? d : d?.data || d?.items || d?.markets || d?.events || d?.results || []);
const nextOf = (d) => d?.next || d?.cursor?.next || d?.pagination?.next || null;
const nameOf = (t) => (typeof t === "string" ? t : t?.name || t?.marketType || t?.id || t?.key || "");
export const isDDType = (t) => /DOUBLE[_\s-]?DOUBLE/i.test(t) && !/TRIPLE|HALF|QUARTER|1ST|FIRST/i.test(t);

/** True once a start time (ms, seconds or ISO) has passed. Unknown start times are kept. */
export function started(start, now = Date.now) {
  if (start == null || start === "") return false;
  let t = typeof start === "number" ? start : /^\d+$/.test(String(start)) ? Number(start) : Date.parse(start);
  if (!Number.isFinite(t)) return false;
  if (t < 1e12) t *= 1000; // seconds
  return t <= now();
}

/** Novig quotes probabilities (0-1). */
export const toAm = (p) => (p >= 0.5 ? Math.round((-100 * p) / (1 - p)) : Math.round((100 * (1 - p)) / p));
const num = (x) => (x == null || x === "" ? null : Number(x));

/** Player name from a prop market (fields first, then the description text). */
export function playerOf(m) {
  const direct = m.player?.name || m.playerName || m.participant?.name || m.competitor?.name;
  if (direct) return direct;
  let s = String(m.description || "").split(/\s+[—–-]\s+/)[0];
  s = s.replace(/\s+-?[\d.]*\s*DOUBLE_DOUBLE\s*$/i, "");
  s = s.replace(/\b(to\s+(record|get)\s+a\s+)?double[\s-]?double\b.*$/i, "").replace(/[:\s]+$/, "").trim();
  return s || null;
}

/** One double-double market -> what you'd pay for Yes right now, and the fair midpoint. */
export function priceMarket(m) {
  const outs = m.outcomes || [];
  const side = (o) => String(o.side || o.name || "").toUpperCase();
  const yes = outs.find((o) => ["YES", "OVER"].includes(side(o)));
  const no = outs.find((o) => ["NO", "UNDER"].includes(side(o)));
  if (!yes) return null;
  const yesBid = num(yes.bid?.price), noBid = num(no?.bid?.price), last = num(yes.last);
  // The book only holds bids: buying Yes now costs 1 - (best No bid).
  const ask = noBid != null ? +(1 - noBid).toFixed(4) : null;
  const mid = ask != null && yesBid != null ? (ask + yesBid) / 2 : ask ?? yesBid ?? last;
  if (mid == null || mid <= 0 || mid >= 1) return null;
  return {
    outcome: yes.outcomeId ?? null, // for a parlay quote
    ask, bid: yesBid, last, fair: +mid.toFixed(4),
    ask_odds: ask != null && ask > 0 && ask < 1 ? toAm(ask) : null,
    fair_odds: toAm(mid),
    liquidity: no?.bid?.qty != null ? no.bid.qty / 100 : null, // payout available at the ask, in dollars (contracts pay 1 cent each)
  };
}

const cache = { t: 0, v: null };
/** Every open NBA double-double market on Novig, priced. Cached 60s per warm instance. */
export async function novigDD({ fetchImpl = fetch, ttl = 60_000, debug = false, now = Date.now } = {}) {
  if (!debug && cache.v && Date.now() - cache.t < ttl) return cache.v;
  const key = loadKey();
  const get = (path, params) => novigGet(path, params, { fetchImpl, key });

  const types = listOf(await get("/v3/types/markets")).map(nameOf).filter(Boolean);
  const ddTypes = (process.env.NOVIG_DD_TYPE ? [process.env.NOVIG_DD_TYPE] : types.filter(isDDType));
  if (!ddTypes.length) throw new Error(`No double-double market type on Novig. Types: ${types.slice(0, 60).join(", ")}`);

  const raw = [];
  for (const marketType of ddTypes) {
    let after = null, pages = 0;
    do {
      const d = await get("/v3/catalog/markets", { league: "NBA", marketType, limit: 1000, after });
      raw.push(...listOf(d));
      after = nextOf(d);
    } while (after && ++pages < 5);
  }

  const eventIds = [...new Set(raw.map((m) => m.eventId).filter(Boolean))];
  const events = {};
  await Promise.all(eventIds.map(async (id) => {
    try { const e = await get(`/v3/catalog/events/${id}`); events[id] = e?.data || e; } catch { events[id] = null; }
  }));

  const players = [];
  for (const m of raw) {
    if (m.status && !/OPEN/i.test(m.status)) continue;
    if (started(m.startsTs, now)) continue; // game already tipped off
    const price = priceMarket(m);
    const player = playerOf(m);
    if (!price || !player) continue;
    const e = events[m.eventId] || {};
    const game = e.description || e.name || [e.awayTeam?.name || e.away?.name, e.homeTeam?.name || e.home?.name].filter(Boolean).join(" at ") || "";
    players.push({ id: m.marketId, player, desc: m.description || "", event: { id: m.eventId, game, start: e.startsTs ?? m.startsTs ?? null }, fee: m.fee ?? null, ...price });
  }
  // the event's start wins over the market's when Novig sends both
  for (let i = players.length - 1; i >= 0; i--) if (started(players[i].event.start, now)) players.splice(i, 1);
  players.sort((a, b) => (a.event.start ?? 0) - (b.event.start ?? 0) || b.fair - a.fair);
  const out = { updated_at: new Date().toISOString(), market_types: ddTypes, players };
  if (debug) out.debug = { all_types: types, sample_market: raw[0] || null, sample_event: events[eventIds[0]] || null, markets: raw.length };
  cache.v = out; cache.t = Date.now();
  return out;
}

const PROP_TYPES = { POINTS: "pts", REBOUNDS: "reb", ASSISTS: "ast", REBOUNDS_ASSISTS: "ra", POINTS_REBOUNDS: "pr", POINTS_ASSISTS: "pa", POINTS_REBOUNDS_ASSISTS: "pra", THREE_POINTERS_MADE: "threes", STEALS: "stl", BLOCKS: "blk", TRIPLE_DOUBLE: "td" };
/** Every open pregame NBA player line: { key, stat, n, start, leg: { outcomeId, ask, p } } ("over 9.5" is n = 10). */
export async function novigProps({ fetchImpl = fetch, now = Date.now, live = false } = {}) {
  const key = loadKey(), out = [];
  let after = null, pages = 0;
  do {
    const d = await novigGet("/v3/catalog/markets", { league: "NBA", marketType: Object.keys(PROP_TYPES).join(","), limit: 2000, after }, { fetchImpl, key });
    for (const m of listOf(d)) {
      const stat = PROP_TYPES[m.marketType], strike = Number(m.strike);
      const over = (m.outcomes || []).find((o) => /^(over|yes)/i.test(o.side || o.name || "")), under = (m.outcomes || []).find((o) => /^(under|no)/i.test(o.side || o.name || ""));
      if (!stat || !over?.outcomeId || (m.status && !/OPEN/i.test(m.status)) || !m.startsTs || started(m.startsTs, now) !== live) continue;
      const name = m.player?.name || m.playerName || String(m.description || "").replace(new RegExp(`\\s+-?[\\d.]*\\s*${m.marketType}\\s*$`, "i"), "").trim();
      if (!name || (stat !== "td" && !(strike % 1))) continue;
      const bid = num(under?.bid?.price), ask = bid != null ? +(1 - bid).toFixed(4) : null;
      out.push({ key: normName(name), stat, n: stat === "td" ? 1 : strike + 0.5, start: Number(m.startsTs), leg: { outcomeId: over.outcomeId, ask,
        // Novig contracts pay 1 cent each, so 100 of them match one $1 contract elsewhere.
        bids: { over: num(over.bid?.price) ? [num(over.bid.price), (over.bid.qty || 0) / 100] : null, under: bid ? [bid, (under.bid.qty || 0) / 100] : null } } });
    }
    after = nextOf(d);
  } while (after && ++pages < 10);
  return out;
}

/** Novig's own price for a parlay (public quote endpoint, no key): { price } or { why }. */
export async function novigParlay(outcomeIds, { fetchImpl = fetch } = {}) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetchImpl(`${HOST()}/rfq/v2/quote/unauthenticated`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ outcomeIds }), signal: AbortSignal.timeout(15_000) });
    if (r.status === 429 && attempt < 2) { await new Promise((ok) => setTimeout(ok, Math.min(5, Number(r.headers.get("retry-after")) || 1) * 1000)); continue; }
    const d = await r.json().catch(() => ({})), price = Number(d.price);
    if (r.ok && price > 0 && price < 1) return { price };
    return { why: r.status === 404 ? "Nobody on Novig quoted this" : r.status === 429 ? "Novig is rate limiting. Try again in a moment." : `Novig: ${String(d.message || d.error || d.reason || "HTTP " + r.status).slice(0, 140)}` };
  }
}
export const novigParlayUrl = (ids) => `https://novig.com/events/${ids.join(",")}/novig`;

/** Parlay of Novig legs: for the DD Odds slip; multiplies the single-leg prices. */
export function parlay(legs) {
  const pAsk = legs.every((l) => l.ask != null) ? legs.reduce((p, l) => p * l.ask, 1) : null;
  const pFair = legs.reduce((p, l) => p * l.fair, 1);
  return {
    ask: pAsk, ask_odds: pAsk ? toAm(pAsk) : null, ask_multiplier: pAsk ? +(1 / pAsk).toFixed(2) : null,
    fair: pFair, fair_odds: toAm(pFair), fair_multiplier: +(1 / pFair).toFixed(2),
    same_game: new Set(legs.map((l) => l.event?.id)).size < legs.length,
  };
}

/**
 * Find a Novig player in ESPN's rosters ({normName: {name, photo, team}}): exact name, then a roster
 * name found inside the market description, then a unique last-name + first-initial match.
 */
export function matchPlayer(name, desc, espn) {
  const k = normName(name);
  if (espn[k]) return espn[k];
  const d = ` ${normName(desc)} `;
  const inDesc = Object.keys(espn).filter((key) => key.includes(" ") && d.includes(` ${key} `)).sort((a, b) => b.length - a.length);
  if (inDesc.length) return espn[inDesc[0]];
  const w = k.split(" ");
  if (w.length < 2) return null;
  const hits = Object.keys(espn).filter((key) => { const kw = key.split(" "); return kw[kw.length - 1] === w[w.length - 1] && kw[0][0] === w[0][0]; });
  return hits.length === 1 ? espn[hits[0]] : null;
}
