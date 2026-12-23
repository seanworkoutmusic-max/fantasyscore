import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { parseGameCode, groupPlayers, tripleDoubleLegs, bestQuote, kalshiSign, loadKalshiKey, kalshiGameUrl, kalshiComboUrl, teamCode } from "../lib/kalshi.js";
import { parseLegs, sgpPrice, resetLimiter, clearPrices } from "../lib/sgp.js";
import { runScan } from "../lib/scanner.js";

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

test("legs are 10/10/10, or Kalshi's lowest points line above 10", () => {
  const [a] = groupPlayers({ pts: [mk("KXNBAPTS", "PHIVEDGECOMBE77", "VJ Edgecombe", 10), mk("KXNBAPTS", "PHIVEDGECOMBE77", "VJ Edgecombe", 15)], reb: [mk("KXNBAREB", "PHIVEDGECOMBE77", "VJ Edgecombe", 10)], ast: [mk("KXNBAAST", "PHIVEDGECOMBE77", "VJ Edgecombe", 10)] });
  assert.equal(a.team, "PHI");
  assert.deepEqual(tripleDoubleLegs(a).map((l) => l.threshold), [10, 10, 10]);
  delete a.lines.pts[10];
  assert.deepEqual(tripleDoubleLegs(a).map((l) => l.threshold), [15, 10, 10]);
  delete a.lines.ast[10];
  assert.equal(tripleDoubleLegs(a), null);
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
  assert.equal(ev.find((e) => e.type === "kalshi").price, 0.0448);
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
  assert.equal(ev[0].kalshi, false);
  assert.ok(!log.some((l) => l.path.includes("rfqs")));
  assert.equal(ev.filter((e) => e.type === "sgp").length, 3);
});

test("live games are ignored", () => assert.deepEqual(parseLegs({ events: [{ live: true, date: day.toISOString(), odds: [] }] }), {}));
