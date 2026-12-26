import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { parseGameCode, groupPlayers, tripleDoubleOptions, bestQuote, kalshiSign, loadKalshiKey, kalshiGameUrl, kalshiComboUrl, teamCode } from "../lib/kalshi.js";
import { parseLegs, sgpPrice, resetLimiter, clearPrices } from "../lib/sgp.js";
import { runScan, buildRows } from "../lib/scanner.js";
import { eventSlugs, propPlayers, bestBuy, loadPolymarketKey, polymarketSign } from "../lib/polymarket.js";

const day = new Date(Date.now() + 86400_000);
const et = day.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const [y, m, d] = et.split("-");
const CODE = `${y.slice(2)}${["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][m - 1]}${d}BOSPHI`;
const mk = (series, tag, name, t) => ({ ticker: `${series}-${CODE}-${tag}-${t}`, event_ticker: `${series}-${CODE}`, yes_sub_title: `${name}: ${t}+`, floor_strike: t - 0.5 });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test("game codes, team names and links", () => {
  assert.deepEqual(parseGameCode("26DEC23SASBKN"), { date: "2026-12-23", away: "SAS", home: "BKN" });
  assert.equal(parseGameCode("nope"), null);
  assert.equal(teamCode("Portland Trail Blazers"), "POR");
  assert.equal(teamCode("Philadelphia 76ers"), "PHI");
  assert.equal(kalshiGameUrl({ away: "SAS", home: "BKN" }), "https://kalshi.com/combos/games/sa-spurs-at-bkn-nets/props");
});

test("exact-combo link matches a link shared from Kalshi", () => {
  assert.equal(kalshiComboUrl("KXMVECROSSCATEGORY-S2026YMCYRYEZQ2JBOIML-3P4MCMQMR", { away: "IND", home: "LAL" }),
    "https://kalshi.com/markets/kxmvecrosscategory/indiana-vs-los-angeles-l/KXMVECROSSCATEGORY-S2026YMCYRYEZQ2JBOIML?marketTicker=KXMVECROSSCATEGORY-S2026YMCYRYEZQ2JBOIML-3P4MCMQMR");
  assert.equal(kalshiComboUrl(null, { away: "IND", home: "LAL" }), null);
});

test("legs are 10/10/10, or the next points line most books list", () => {
  const T = "VJEDGECOMBE77", all = (s) => [10, 15, 20].map((n) => mk(s, "PHI" + T, "VJ Edgecombe", n));
  const [a] = groupPlayers({ pts: all("KXNBAPTS"), reb: all("KXNBAREB"), ast: all("KXNBAAST") });
  assert.equal(a.team, "PHI");
  assert.deepEqual(tripleDoubleOptions(a).map((l) => l[0].threshold), [10, 15, 20]);
  const g = (...pts) => ({ games: { [`${et}|BOS|PHI`]: { start: day.toISOString(), players: { "vj edgecombe": { pts: Object.fromEntries(pts.map((n) => [n - 0.5, { sgp: "p" + n, p: 0.5 }])), reb: { 9.5: { sgp: "r", p: 0.3 } }, ast: { 9.5: { sgp: "a", p: 0.3 } } } } } } });
  const pts = (books) => buildRows([a], books)[0]?.legs[0].threshold;
  assert.equal(pts({ draftkings: g(10, 15), fanduel: g(10, 15), betmgm: g(10), fanatics: g(15) }), 10);
  assert.equal(pts({ draftkings: g(10, 15), fanduel: g(10, 15), betmgm: g(15), fanatics: g(15) }), 15);
  assert.equal(pts({ draftkings: g(25) }), undefined);
  delete a.lines.ast[10];
  assert.deepEqual(tripleDoubleOptions(a), []);
});

test("best quote is the lowest Yes cost among open quotes", () => {
  assert.deepEqual(bestQuote([{ status: "open", no_bid_dollars: "0.9400" }, { status: "open", no_bid_dollars: "0.9552" }, { status: "cancelled", no_bid_dollars: "0.99" }, { status: "open", no_bid_dollars: "0" }]), { price: 0.0448, makers: 2 });
  assert.equal(bestQuote([]), null);
});

test("signs like Kalshi's docs: RSA-PSS and Ed25519, query string left out", () => {
  const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }), ed = crypto.generateKeyPairSync("ed25519");
  const msg = Buffer.from("123GET/trade-api/v2/communications/quotes");
  const key = loadKalshiKey(rsa.privateKey.export({ type: "pkcs1", format: "pem" }).replace(/\n/g, "\\n"));
  assert.ok(crypto.verify("sha256", msg, { key: rsa.publicKey, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, Buffer.from(kalshiSign("123", "GET", "/trade-api/v2/communications/quotes?rfq_id=1", key), "base64")));
  const bare = loadKalshiKey(ed.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"));
  assert.ok(crypto.verify(null, msg, ed.publicKey, Buffer.from(kalshiSign("123", "GET", "/trade-api/v2/communications/quotes", bare), "base64")));
  assert.throws(() => loadKalshiKey("garbage"), /could not be read/);
});

test("the SGP limiter gives up at the deadline instead of going over the plan", async () => {
  process.env.ODDSBLAZE_API_KEY = "k"; process.env.SGP_PER_MIN = "2"; resetLimiter(); clearPrices();
  let n = 0;
  const f = async () => { n++; return json({ price: "+1100" }); };
  const deadline = Date.now() + 500;
  const r = await Promise.all(["a", "b", "c"].map((s) => sgpPrice("draftkings", [s], { fetchImpl: f, deadline })));
  assert.equal(n, 2);
  assert.deepEqual(r.map((x) => x.late || x.odds), [1100, 1100, true]);
  delete process.env.SGP_PER_MIN;
});

function world() {
  const log = [];
  const odds = (book) => ({ events: [{ id: "1", date: day.toISOString(), live: false, teams: { away: { name: "Boston Celtics" }, home: { name: "Philadelphia 76ers" } },
    odds: ["Points", "Rebounds", "Assists"].flatMap((s) => [["Over", s], ["Under", s + "U"]].map(([side, id]) => ({ market: `Player ${s}`, price: "+200", sgp: `${book}-${id}`, player: { name: "V.J. Edgecombe" }, selection: { side, line: 9.5 } }))) }] });
  const f = async (url, o = {}) => {
    const u = new URL(url), method = o.method || "GET", body = o.body ? JSON.parse(o.body) : null;
    log.push({ method, host: u.host, path: u.pathname, body });
    if (u.host === "odds.oddsblaze.com") return u.searchParams.get("sportsbook") === "betmgm" ? json({}, 403) : json(odds(u.searchParams.get("sportsbook")));
    if (u.host === "draftkings.sgp.oddsblaze.com") return json({ price: "+1100", links: { desktop: "https://sportsbook.draftkings.com/x", mobile: "dk://x" } });
    if (u.host === "fanduel.sgp.oddsblaze.com") return json({ message: "Cannot be combined" }, 422);
    if (u.host === "fanatics.sgp.oddsblaze.com") return json({ price: "+1000" });
    if (u.pathname.endsWith("/markets")) { const s = u.searchParams.get("series_ticker"); return json({ markets: [mk(s, "PHIVEDGECOMBE77", "VJ Edgecombe", 10)], cursor: "" }); }
    if (u.pathname.includes("/multivariate_event_collections/")) return json({ market_ticker: "KXMVE-1", event_ticker: "KXMVE" });
    if (u.pathname.endsWith("/rfqs")) return json({ id: "rfq1" }, 201);
    if (u.pathname.endsWith("/quotes")) return json({ quotes: [{ status: "open", no_bid_dollars: "0.9552" }] });
    if (method === "DELETE") return new Response(null, { status: 204 });
    throw new Error("unexpected " + url);
  };
  return { f, log };
}
const setKey = () => { process.env.KALSHI_API_KEY_ID = "id"; process.env.KALSHI_PRIVATE_KEY = crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }); };

test("full scan: prices the same legs everywhere, cancels its quote request and never trades", async () => {
  process.env.ODDSBLAZE_API_KEY = "k"; setKey(); resetLimiter(); clearPrices();
  const { f, log } = world(), ev = [];
  await runScan((e) => ev.push(e), { fetchImpl: f, espn: async () => ({}), quoteOpts: { wait: 30, poll: 10 } });
  const rows = ev[0].rows;
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].books, ["draftkings", "fanduel", "fanatics"]);
  assert.match(ev[0].books.betmgm, /plan/);
  assert.equal(ev.find((e) => e.type === "quote").price, 0.0448);
  assert.equal(ev.find((e) => e.book === "draftkings").odds, 1100);
  assert.equal(ev.find((e) => e.book === "draftkings").link, "https://sportsbook.draftkings.com/x");
  assert.equal(ev.find((e) => e.book === "fanduel").none, true);
  assert.equal(ev.at(-1).type, "done");
  assert.deepEqual(log.find((l) => l.host === "draftkings.sgp.oddsblaze.com").body, ["draftkings-Points", "draftkings-Rebounds", "draftkings-Assists"]);
  const writes = log.filter((l) => l.host.includes("kalshi") && l.method !== "GET").map((l) => `${l.method} ${l.path}`);
  assert.deepEqual(writes, ["POST /trade-api/v2/multivariate_event_collections/KXMVECROSSCATEGORY-R", "POST /trade-api/v2/communications/rfqs", "DELETE /trade-api/v2/communications/rfqs/rfq1"]);
  assert.ok(!JSON.stringify(ev).includes("draftkings-Points"));
});

test("without a Kalshi key it still lists the books' prices", async () => {
  delete process.env.KALSHI_API_KEY_ID; delete process.env.KALSHI_PRIVATE_KEY; resetLimiter(); clearPrices();
  const { f, log } = world(), ev = [];
  await runScan((e) => ev.push(e), { fetchImpl: f, espn: async () => ({}) });
  assert.equal(ev[0].keyed, false);
  assert.ok(!log.some((l) => l.path.includes("rfqs")));
  assert.equal(ev.filter((e) => e.type === "sgp").length, 3);
});

test("live games are ignored", () => assert.deepEqual(parseLegs({ events: [{ live: true, date: day.toISOString(), odds: [] }] }), {}));

test("Polymarket US: slugs, signing and best price", () => {
  assert.equal(eventSlugs({ date: "2026-12-23", away: "POR", home: "BOS" })[0], "nba-por-bos-2026-12-23");
  assert.equal(eventSlugs({ date: "2026-06-03", away: "NYK", home: "SAS" })[0], "nba-ny-sa-2026-06-03");
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const seed = privateKey.export({ type: "pkcs8", format: "der" }).subarray(-32), pub = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
  for (const raw of [seed, Buffer.concat([seed, pub])]) {
    const sig = polymarketSign("1", "GET", "/v1/rfqs/quotes?limit=1", loadPolymarketKey(raw.toString("base64")));
    assert.ok(crypto.verify(null, Buffer.from("1GET/v1/rfqs/quotes"), publicKey, Buffer.from(sig, "base64")));
  }
  assert.throws(() => loadPolymarketKey("bad"), /could not be read/);
  assert.deepEqual(bestBuy([{ status: "QUOTE_STATUS_ACTIVE", buyPrice: "0.0520" }, { status: "QUOTE_STATUS_ACTIVE", buyPrice: "0.0480" }, { status: "QUOTE_STATUS_DELETED", buyPrice: "0.01" }, { status: "QUOTE_STATUS_ACTIVE", buyPrice: "0" }]), { price: 0.048, makers: 2 });
  assert.deepEqual(propPlayers({ slug: "e", markets: [{ sportsMarketType: "basketball_player_points", line: 10, slug: "s", comboEnabled: false, metadata: { playerName: "A B" } }] }, {}), []);
});

test("Polymarket US: full scan quotes the combo, cancels and never accepts", async () => {
  process.env.ODDSBLAZE_API_KEY = "k"; process.env.POLYMARKET_GAP_MS = "5"; resetLimiter(); clearPrices();
  process.env.POLYMARKET_KEY_ID = "id"; process.env.POLYMARKET_SECRET_KEY = crypto.randomBytes(32).toString("base64");
  const w = world(), log = [], ev = [], slug = `nba-bos-phi-${et}`;
  const mkt = (type, st, line) => ({ slug: `astatc-${slug}-${st}-vjedg-gte${line}`, sportsMarketType: `basketball_player_${type}`, line, comboEnabled: true, active: true, closed: false, metadata: { playerName: "VJ Edgecombe" } });
  const f = async (url, o = {}) => {
    const u = new URL(url), method = o.method || "GET";
    if (!u.host.includes("polymarket")) return w.f(url, o);
    log.push({ line: `${method} ${u.pathname}`, body: o.body && JSON.parse(o.body) });
    if (u.pathname === `/v1/events/slug/${slug}`) return json({ event: { slug, markets: [mkt("points", "pts", 10), mkt("points", "pts", 15), mkt("rebounds", "reb", 10), mkt("assists", "ast", 10)] } });
    if (u.pathname === "/v1/combos") return json({ combo: { id: "crossd-1", state: "INSTRUMENT_STATE_OPEN" } });
    if (u.pathname === "/v1/rfqs") return json({ rfqId: "r1" });
    if (u.pathname === "/v1/rfqs/quotes") return json({ quotes: [{ rfqId: "r1", status: "QUOTE_STATUS_ACTIVE", buyPrice: "0.0500" }, { rfqId: "other", status: "QUOTE_STATUS_ACTIVE", buyPrice: "0.0100" }] });
    if (method === "DELETE") return new Response(null, { status: 204 });
    throw new Error("unexpected " + url);
  };
  await runScan((e) => ev.push(e), { venue: "polymarket", fetchImpl: f, espn: async () => ({ "vj edgecombe": { team: "PHI" } }), quoteOpts: { wait: 40 } });
  assert.equal(ev[0].keyed, true); assert.equal(ev[0].fee, 0.11); assert.equal(ev[0].rows[0].team, "PHI");
  assert.equal(ev[0].rows[0].link, `https://polymarket.us/event/${slug}`);
  assert.equal(ev.find((e) => e.type === "quote").price, 0.05);
  assert.equal(ev.find((e) => e.type === "quote").link, "https://polymarket.us/combos/crossd-1");
  assert.deepEqual(log.find((l) => l.line === "POST /v1/combos").body.legs.map((l) => [l.symbol.split("-").slice(-3)[0], l.side]), [["pts", "SIDE_BUY"], ["reb", "SIDE_BUY"], ["ast", "SIDE_BUY"]]);
  assert.deepEqual(log.find((l) => l.line === "POST /v1/rfqs").body, { symbol: "crossd-1", restRemainder: false, cashOrderQty: "10.00" });
  assert.deepEqual(log.filter((l) => !l.line.startsWith("GET")).map((l) => l.line), ["POST /v1/combos", "POST /v1/rfqs", "DELETE /v1/rfqs/r1"]);
});

test("6+ reb & 6+ ast scans two legs and ignores points", async () => {
  delete process.env.KALSHI_API_KEY_ID; process.env.ODDSBLAZE_API_KEY = "k"; resetLimiter(); clearPrices();
  const ev = [], w = world();
  const f = async (url, o) => {
    const u = new URL(url), s = u.searchParams.get("series_ticker");
    if (s) return json({ markets: [4, 6, 10].map((n) => mk(s, "PHIVEDGECOMBE77", "VJ Edgecombe", n)) });
    if (u.host === "odds.oddsblaze.com") return json({ events: [{ date: day.toISOString(), teams: { away: { name: "Boston Celtics" }, home: { name: "Philadelphia 76ers" } },
      odds: ["Rebounds", "Assists"].map((m) => ({ market: `Player ${m}`, price: "+120", sgp: m, player: { name: "VJ Edgecombe" }, selection: { side: "Over", line: 5.5 } })) }] });
    return w.f(url, o);
  };
  await runScan((e) => ev.push(e), { combo: "ra6", fetchImpl: f, espn: async () => ({}) });
  assert.deepEqual(ev[0].rows[0].legs, [{ stat: "reb", threshold: 6 }, { stat: "ast", threshold: 6 }]);
  assert.equal(ev[0].combo, "ra6"); assert.equal(ev[0].left_out, 0);
  const none = []; await runScan((e) => none.push(e), { combo: "ra4", fetchImpl: f, espn: async () => ({}) });
  assert.equal(none[0].rows.length, 0);
});

test("double-double scans 10+ points and 10+ rebounds, and doesn't need assists", async () => {
  delete process.env.KALSHI_API_KEY_ID; process.env.ODDSBLAZE_API_KEY = "k"; resetLimiter(); clearPrices();
  const scan = async (pts, price) => {
    const ev = [], w = world();
    const f = async (url, o) => {
      const u = new URL(url), s = u.searchParams.get("series_ticker");
      if (s) return json({ markets: /AST/.test(s) ? [] : [10, 15].map((n) => mk(s, "PHIVEDGECOMBE77", "VJ Edgecombe", n)) });
      if (u.host === "odds.oddsblaze.com") return json({ events: [{ date: day.toISOString(), teams: { away: { name: "Boston Celtics" }, home: { name: "Philadelphia 76ers" } },
        odds: [["Points", pts], ["Rebounds", 9.5]].map(([m, line]) => ({ market: `Player ${m}`, price, sgp: m, player: { name: "VJ Edgecombe" }, selection: { side: "Over", line } })) }] });
      return w.f(url, o);
    };
    resetLimiter(); clearPrices(); await runScan((e) => ev.push(e), { combo: "pr10", fetchImpl: f, espn: async () => ({}) }); return ev[0].rows;
  };
  assert.deepEqual((await scan(9.5, "-500"))[0].legs, [{ stat: "pts", threshold: 10 }, { stat: "reb", threshold: 10 }]); // 69%: a favorite still shows
  assert.deepEqual((await scan(14.5, "+120"))[0].legs, [{ stat: "pts", threshold: 15 }, { stat: "reb", threshold: 10 }]); // no 10+ posted: next line up
});

test("live scan: drops legs he already has, single last legs skip the parlay price, and finished players are left out", async () => {
  process.env.ODDSBLAZE_API_KEY = "k"; setKey(); resetLimiter(); clearPrices();
  const { streamScan, buildLiveRows } = await import("../lib/scanner.js"), { f, log } = world(), started = new Date(Date.now() - 36e5), date = started.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const L = (ls) => Object.fromEntries(Object.entries(ls).map(([s, ns]) => [s, Object.fromEntries(ns.map((n) => [n, { ticker: `${s}${n}`, event: "KXNBA-E" }]))]));
  const P = (key, ls) => ({ key, name: key, team: "BOS", code: "c", game: { date, away: "BOS", home: "PHI" }, lines: { pts: {}, reb: {}, ast: {}, ...L(ls) } });
  const B = { games: { [`${date}|BOS|PHI`]: { start: started.toISOString(), players: Object.fromEntries(["a", "b", "c", "d"].map((k) => [k, { reb: { 9.5: { sgp: "r", p: 0.4 } }, ast: { 9.5: { sgp: "s", p: 0.5 } }, pts: { 14.5: { sgp: "p", p: 0.6 } } }])) } } };
  const box = { [`${date}|BOS|PHI`]: { clock: "Halftime", away_score: 50, home_score: 48, players: { a: { pts: 12, reb: 7, ast: 6 }, b: { pts: 11, reb: 10, ast: 8 }, c: { pts: 10, reb: 10, ast: 10 }, d: { pts: 4, reb: 5, ast: 5 } } } };
  const all = { pts: [10, 15], reb: [10], ast: [10] }, { rows, done } = buildLiveRows(["a", "b", "c", "d"].map((k) => P(k, all)), { betmgm: B }, box, "td"), by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.deepEqual(done, ["c"]);
  assert.deepEqual([by.a.legs.map((l) => l.stat), by.b.legs.map((l) => l.stat), by.d.legs.map((l) => l.threshold)], [["reb", "ast"], ["ast"], [15, 10, 10]]);
  assert.deepEqual([by.a.hit, by.a.game.clock, by.a.game.live, by.a.stats.reb], [[{ stat: "pts", threshold: 10 }], "Halftime", true, 7]);
  const ev = [], g = async (url, o) => { const u = new URL(url); if (u.host === "odds.oddsblaze.com") { assert.equal(u.searchParams.get("live"), "true"); const r = await f(url, o); if (!r.ok) return r; const d = await r.json(); d.events[0].live = true; return json(d); } return f(url, o); };
  await streamScan((e) => ev.push(e), { venue: "kalshi", combo: "ra6", live: true, fetchImpl: g, espn: async () => ({}), scores: async () => ({}), quoteOpts: { wait: 30, poll: 10 } });
  assert.deepEqual([ev[0].type, ev[0].live, ev.at(-1).type], ["rows", true, "done"], JSON.stringify(ev));
  assert.ok(!log.some((l) => /orders|accept/.test(l.path)));
});
test("live requests go ahead of pregame ones, and a player's prices are taken together or not at all", async () => {
  const { takeSlots, holdPregame } = await import("../lib/sgp.js"); process.env.ODDSBLAZE_API_KEY = "k"; process.env.SGP_PER_MIN = "3"; resetLimiter(); clearPrices();
  const f = async () => json({ price: "+200" }), release = holdPregame(), end = Date.now() + 900, pre = sgpPrice("betmgm", ["x"], { fetchImpl: f, deadline: end });
  assert.equal(await takeSlots(2, end), true); assert.equal(await takeSlots(2, end), false);
  assert.equal((await sgpPrice("betmgm", ["y"], { fetchImpl: f, deadline: end, taken: true })).odds, 200);
  release(); assert.equal((await pre).odds, 200); delete process.env.SGP_PER_MIN; resetLimiter();
});
