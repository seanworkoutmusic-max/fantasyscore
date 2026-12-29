import test from "node:test";
import assert from "node:assert/strict";
import { findPairs, kalshiGame, canon, teamOf, bookOffers, kalshiOffers, novigOffers, polyOffers, withFee, soFar, findArbs } from "../lib/arbs.js";

const start = new Date(Date.now() + 3 * 3600_000).toISOString(), day = new Date(start).toLocaleDateString("en-CA", { timeZone: "America/New_York" }), g = `${day}|HOU|PHI`;
const code = `${day.slice(2, 4)}${["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][+day.slice(5, 7) - 1]}${day.slice(8)}HOUPHI`;
const feed = (odds, live = false) => ({ updated: new Date().toISOString(), events: [{ live, date: live ? new Date(Date.now() - 3600_000).toISOString() : start, teams: { away: { name: "Houston Texans" }, home: { name: "Philadelphia Eagles" } }, odds }] });
const prop = (side, line, price, name = "Nico Collins", market = "Player Receiving Yards") => ({ market, price, player: { name }, selection: { side, line } });
const show = (o) => [o.stat, o.side, o.line];
const o = (side, line, v, cost) => ({ g, who: "x", stat: "rec", side, line, v, cost });

test("team codes: Kalshi's 2 and 3 letter NFL codes split correctly", () => {
  assert.equal(kalshiGame("nfl", "26DEC27SFKC"), "2026-12-27|SF|KC"); assert.equal(kalshiGame("nfl", "26DEC27TENLV"), "2026-12-27|TEN|LV"); assert.equal(kalshiGame("nfl", "26DEC27NENYJ"), "2026-12-27|NE|NYJ");
  assert.equal(kalshiGame("nfl", "26DEC25LARSEA"), "2026-12-25|LAR|SEA"); assert.equal(kalshiGame("nba", "26DEC25SASNYK"), "2026-12-25|SAS|NYK"); assert.equal(kalshiGame("nfl", "26DEC27XXXYY"), null);
  assert.equal(canon("nfl", "jax"), "JAC"); assert.equal(teamOf("nfl", "San Francisco 49ers"), "SF"); assert.equal(teamOf("nba", "New York Knicks"), "NYK");
});
test("a pair must cover every result, at two different places", () => {
  assert.equal(findPairs([o("o", 4.5, "a", 0.45), o("u", 4.5, "b", 0.5)]).length, 1);
  assert.equal(findPairs([o("o", 4.5, "a", 0.45), o("u", 5.5, "b", 0.5)]).length, 1); // middle: 5 wins both
  assert.equal(findPairs([o("o", 5.5, "a", 0.45), o("u", 4.5, "b", 0.5)]).length, 0); // 5 loses both
  assert.equal(findPairs([o("o", 4.5, "a", 0.45), o("u", 4.5, "a", 0.5)]).length, 0);
  assert.equal(findPairs([o("o", 4.5, "a", 0.52), o("u", 4.5, "b", 0.52)]).length, 0);
  assert.equal(findPairs([o("o", 4.5, "a", 0.1), o("u", 4.5, "b", 0.2)]).length, 0); // too good: mislabeled
  assert.equal(findPairs([o("o", 4.5, "a", 0.45), o("u", 4.5, "b", 0.5), o("u", 4.5, "c", 0.6)])[0].offers.length, 2);
});
test("spreads and moneylines land on one scale, the home margin", () => {
  const b = bookOffers(feed([{ market: "Point Spread", price: "-110", selection: { name: "Houston Texans", line: -6.5 } }, { market: "Point Spread", price: "-110", selection: { name: "Philadelphia Eagles", line: 6.5 } }, { market: "Moneyline", price: "+245", selection: { name: "Philadelphia Eagles" } }]), "fanduel", "nfl", false);
  assert.deepEqual(b.map(show), [["margin", "u", -6.5], ["margin", "o", -6.5], ["margin", "o", 0]]);
  const ask = { yes_ask_dollars: "0.40", yes_ask_size_fp: "50", no_ask_dollars: "0.62", yes_bid_size_fp: "70" };
  const k = kalshiOffers([{ ticker: `KXNFLSPREAD-${code}-HOU7`, floor_strike: 6.5, ...ask }, { ticker: `KXNFLSPREAD-${code}-PHI3`, floor_strike: 2.5, ...ask }], "spread", "nfl", false);
  assert.deepEqual(k.map(show), [["margin", "u", -6.5], ["margin", "o", -6.5], ["margin", "o", 2.5], ["margin", "u", 2.5]]);
  assert.deepEqual([k[0].avail, k[1].avail], [50, 70]); assert.equal(k[0].g, g);
  const n = novigOffers([{ marketType: "SPREAD", eventId: "e", strike: "6.5", startsTs: Date.parse(start), outcomes: [{ side: "HOME", name: "PHI +6.5", outcomeId: "h", bid: { price: "0.45", qty: 1000 } }, { side: "AWAY", name: "HOU -6.5", outcomeId: "a", bid: { price: "0.5", qty: 5000 } }] }], "nfl", false);
  assert.deepEqual(n.map((x) => [...show(x), x.raw, x.avail]), [["margin", "o", -6.5, 0.5, 50], ["margin", "u", -6.5, 0.55, 10]]);
  const side = (long, name) => ({ long, team: { name } }), mk = (line, long, short) => ({ slug: "s", sportsMarketType: "football_team_full_game_spread", line, bestBidQuote: { value: "0.4" }, bestAskQuote: { value: "0.42" }, marketSides: [side(true, long), side(false, short)] });
  assert.deepEqual(polyOffers({ slug: "e", markets: [mk(-6.5, "Houston Texans", "Philadelphia Eagles")] }, g, "nfl", false).map((x) => [...show(x), x.raw]), [["margin", "u", -6.5, 0.42], ["margin", "o", -6.5, 0.6]]);
});
test("props: 65+ at an exchange is Over 64.5 at a book, and fees are added", () => {
  const p = polyOffers({ slug: "e", markets: [{ slug: "s", sportsMarketType: "football_player_receiving_yards", line: 65, metadata: { playerName: "Nico Collins" }, bestBidQuote: { value: "0.4" }, bestAskQuote: { value: "0.5" }, marketSides: [] }] }, g, "nfl", false);
  assert.deepEqual(show(p[0]), ["rec_yds", "o", 64.5]); assert.equal(p[0].cost, withFee("polymarket", 0.5)); assert.ok(p[0].cost > 0.52);
  assert.equal(withFee("kalshi", 0.5), 0.5175); assert.ok(withFee("novig", 0.5, false) < withFee("novig", 0.5, true));
  assert.equal(soFar("rry", { rush_yds: 10, rec_yds: 5 }), 15); assert.equal(soFar("ints", {}), null); assert.equal(soFar("rec", null), null);
});
const world = (books, { kalshi = [], poly = null, bookBids = {} } = {}) => { process.env.ODDSBLAZE_API_KEY = "k"; delete process.env.NOVIG_KEY_ID; delete process.env.NOVIG_PRIVATE_KEY; return async (url) => {
  const u = new URL(url), json = (b, s = 200) => new Response(JSON.stringify(b), { status: s });
  if (u.host === "odds.oddsblaze.com") return books[u.searchParams.get("sportsbook")] ? json(books[u.searchParams.get("sportsbook")]) : json({}, 429);
  if (u.host.includes("kalshi")) return json({ markets: kalshi.filter((m) => m.ticker.startsWith((u.searchParams.get("event_ticker") || u.searchParams.get("series_ticker")) + "-")) });
  if (u.host === "gateway.polymarket.us") return u.pathname.endsWith("/book") ? json({ marketData: bookBids }) : poly ? json({ event: poly }) : json({}, 404);
  return json({}, 404); }; };
test("end to end: book Over against a Kalshi No, with size, link and failures reported", async () => {
  const f = world({ fanatics: feed([prop("Over", 64.5, "+130")]) }, { kalshi: [{ ticker: `KXNFLRECYDS-${code}-HOUNCOLLINS12-65`, event_ticker: `KXNFLRECYDS-${code}`, floor_strike: 64.5, yes_sub_title: "Nico Collins: 65+", yes_ask_dollars: "0.55", yes_ask_size_fp: "9", no_ask_dollars: "0.50", yes_bid_size_fp: "240" }] });
  const d = await findArbs("nfl", { fetchImpl: f, espn: async () => ({}) }), [r] = d.rows;
  assert.equal(d.rows.length, 1); assert.equal(r.player, "Nico Collins"); assert.deepEqual(r.offers.map((x) => [x.s, x.l, x.v]), [["o", 64.5, "fanatics"], ["u", 64.5, "kalshi"]]);
  assert.equal(r.offers[1].a, 240); assert.match(r.offers[1].k, /kalshi\.com\/markets\/kxnflrecyds/); assert.equal(d.sources.betmgm, "HTTP 429"); assert.equal(d.sources.novig, "no response");
});
test("a Polymarket arb is dropped when the order book no longer has the price", async () => {
  const poly = { slug: "nfl-hou-phi", markets: [{ slug: "s", sportsMarketType: "football_player_receiving_yards", line: 65, metadata: { playerName: "Nico Collins" }, bestBidQuote: { value: "0.52" }, bestAskQuote: { value: "0.55" }, marketSides: [] }] }, books = { fanatics: feed([prop("Over", 64.5, "+130")]) };
  const run = (px) => findArbs("nfl", { fetchImpl: world(books, { poly, bookBids: { bids: [{ px: { value: px }, qty: "300" }], offers: [] } }), espn: async () => ({}) });
  assert.equal((await run("0.52")).rows[0].offers[1].a, 300); assert.equal((await run("0.40")).rows.length, 0);
});
test("orders too small to bet are ignored, and only the best pair per two places is kept", async () => {
  const poly = { slug: "nfl-hou-phi", markets: [{ slug: "s", sportsMarketType: "football_player_receiving_yards", line: 65, metadata: { playerName: "Nico Collins" }, bestBidQuote: { value: "0.52" }, bestAskQuote: { value: "0.55" }, marketSides: [] }] };
  const run = (qty) => findArbs("nfl", { fetchImpl: world({ fanatics: feed([prop("Over", 64.5, "+130")]) }, { poly, bookBids: { bids: [{ px: { value: "0.52" }, qty }, { px: { value: "0.30" }, qty: "900" }], offers: [] } }), espn: async () => ({}) });
  assert.equal((await run("3")).rows.length, 0); assert.equal((await run("30")).rows[0].offers[1].a, 30);
  const [r] = findPairs([o("o", 4.5, "a", 0.45), o("o", 3.5, "a", 0.49), o("u", 4.5, "b", 0.5), o("u", 6.5, "b", 0.5)]);
  assert.deepEqual(r.offers.map((x) => x.line), [4.5, 6.5]);
});
test("live: decided lines are dropped and nothing is fetched when no game is on", async () => {
  const books = { fanatics: feed([prop("Over", 64.5, "+130"), prop("Over", 39.5, "+130")], true), betmgm: feed([prop("Under", 64.5, "+110"), prop("Under", 39.5, "+110")], true) };
  const run = (box) => findArbs("nfl", { live: true, fetchImpl: world(books), scores: async () => box, espn: async () => ({}) });
  const d = await run({ "texans|eagles": { clock: "3:24 - 2nd", away_score: 14, home_score: 7, players: { "nico collins": { rec_yds: 41 } } } });
  assert.deepEqual(d.rows[0].offers.map((x) => x.l), [64.5, 64.5]); assert.equal(d.rows[0].has, 41); assert.equal(d.rows[0].game.clock, "3:24 - 2nd");
  const none = await run({}); assert.equal(none.games, 0); assert.deepEqual(none.sources, {});
});

test("Polymarket books come over one stream, in groups of 100, and fall back when it fails", async () => {
  const { polymarketBooks } = await import("../lib/polymarket.js"), sent = [], slugs = Array.from({ length: 130 }, (_, i) => "m" + i);
  const env = { id: process.env.POLYMARKET_KEY_ID, k: process.env.POLYMARKET_SECRET_KEY }; process.env.POLYMARKET_KEY_ID = "id"; process.env.POLYMARKET_SECRET_KEY = Buffer.alloc(32, 7).toString("base64");
  class Socket { constructor(url, o) { this.url = url; this.o = o; setTimeout(() => this.onopen(), 1); } close() {} send(x) { const s = JSON.parse(x).subscribe; sent.push(this.o.headers, s.marketSlugs.length); for (const marketSlug of s.marketSlugs) setTimeout(() => this.onmessage({ data: JSON.stringify({ marketData: { marketSlug, state: "MARKET_STATE_OPEN", bids: [{ px: { value: "0.4" }, qty: "10" }], offers: [{ px: { value: "0.45" }, qty: "7" }] } }) }), 1); } }
  class Bad { constructor() { setTimeout(() => this.onerror(), 1); } close() {} }
  const mem = {}, got = await polymarketBooks(slugs, { Socket, mem, ttl: 1000 });
  assert.equal(Object.keys(got).length, 130); assert.deepEqual([sent[1], sent[3]], [100, 30]); assert.ok(sent[0]["X-PM-Signature"]); assert.deepEqual(got.m0, { over: [[0.4, 10]], under: [[0.55, 7]] });
  await polymarketBooks(slugs, { Socket: Bad, mem, ttl: 1000 }); // all remembered
  let n = 0; const some = await polymarketBooks(slugs, { Socket: Bad, fetchImpl: async () => (++n > 5 ? { ok: false, status: 429 } : { ok: true, json: async () => ({ marketData: {} }) }) });
  assert.equal(Object.keys(some).length, 5); assert.ok(n < 12);
  for (const [k, v] of [["POLYMARKET_KEY_ID", env.id], ["POLYMARKET_SECRET_KEY", env.k]]) if (v == null) delete process.env[k]; else process.env[k] = v;
});

test("a middle that costs a little is kept when both sides win often enough", async () => {
  const { groupCurve } = await import("../lib/arbs.js"), x = (s, l, v, c) => ({ g, who: "x", stat: "ast", side: s, line: l, v, cost: c });
  const list = [x("o", 3.5, "fanatics", 0.55), x("u", 4.5, "a", 0.49), x("o", 4.5, "a", 0.55), x("u", 3.5, "b", 0.6)];
  assert.equal(findPairs(list).length, 0);
  const [r] = findPairs(list, undefined, groupCurve("nba", false)); assert.deepEqual(r.offers.map((z) => [z.v, z.line]), [["fanatics", 3.5], ["a", 4.5]]); assert.ok(r.value > 1.05 && r.value < 1.2, String(r.value));
  assert.equal(findPairs([x("o", 3.5, "fanatics", 0.7), x("u", 4.5, "a", 0.49), x("o", 4.5, "a", 0.55)], undefined, groupCurve("nba", false)).length, 0); // costs too much
});
test("steals + blocks: one market in the odds screen, arbs, middles and EV, counted from both stats", async () => {
  const { soFar, SPORT } = await import("../lib/arbs.js"), { statsOf } = await import("../lib/screen.js"), { curve } = await import("../lib/middle.js"), { findOutliers, parseBook } = await import("../lib/outliers.js");
  assert.equal(SPORT.nba.books["Player Blocks + Steals"], "sb"); assert.ok(statsOf("nba").includes("sb")); assert.equal(soFar("sb", { stl: 2, blk: 1 }), 3);
  assert.ok(curve("sb", 0.6, 1.5)(2.5) < 0.6);
  const feed = (o, u) => parseBook({ events: [{ date: "2099-01-01T00:00:00Z", teams: { away: { name: "A" }, home: { name: "B" } }, odds: [["Over", o], ["Under", u]].map(([side, price]) => ({ market: "Player Blocks + Steals", player: { name: "Z" }, selection: { side, line: 1.5 }, price })) }] }, "nba");
  const [r] = findOutliers({ fanatics: feed("+200", "-260"), draftkings: feed("+100", "-130"), thescore: feed("+100", "-130") }, "nba"); assert.equal(r.prop, "steals + blocks"); assert.equal(r.side, "over"); assert.ok(r.ev > 0.3);
});
