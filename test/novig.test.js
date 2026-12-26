import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { canonicalQuery, stringToSign, sign, loadKey, novigGet, priceMarket, playerOf, novigDD, parlay, toAm, isDDType, matchPlayer, started } from "../lib/novig.js";

test("canonical query: decode, strict re-encode, sort by name then value", () => {
  assert.equal(canonicalQuery("b=2&a=x%20y&a=1&c=a+b&d=it's"), "a=1&a=x%20y&b=2&c=a%2Bb&d=it%27s");
  assert.equal(canonicalQuery(""), "");
});

test("string to sign has six lines and the empty-body hash", () => {
  const s = stringToSign({ ts: 1758400800000, method: "get", path: "/v3/catalog/markets", query: "limit=5&league=NBA" });
  assert.deepEqual(s.split("\n"), ["NOVIG-V3", "1758400800000", "GET", "/v3/catalog/markets", "league=NBA&limit=5",
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"]);
});

test("Ed25519 and P-256 signatures verify (P-256 as DER)", () => {
  for (const type of ["ed25519", "ec"]) {
    const { privateKey, publicKey } = crypto.generateKeyPairSync(type, type === "ec" ? { namedCurve: "prime256v1" } : {});
    const pem = privateKey.export({ type: "pkcs8", format: "pem" });
    const key = loadKey(pem.replace(/\n/g, "\\n")); // pasted with escaped newlines
    const sig = Buffer.from(sign("hello", key), "base64");
    const ok = type === "ed25519" ? crypto.verify(null, Buffer.from("hello"), publicKey, sig)
      : crypto.verify("sha256", Buffer.from("hello"), { key: publicKey, dsaEncoding: "der" }, sig);
    assert.ok(ok, type);
    if (type === "ed25519") assert.equal(sig.length, 64);
  }
});

test("signed GET sends the headers and the canonical query", async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  let seen;
  const fetchImpl = async (url, opts) => { seen = { url, headers: opts.headers }; return { ok: true, status: 200, json: async () => ({ ok: 1 }) }; };
  await novigGet("/v3/catalog/markets", { marketType: "X", league: "NBA" }, { fetchImpl, key: privateKey, keyId: "kid", now: () => 1700000000000 });
  assert.match(seen.url, /\/v3\/catalog\/markets\?league=NBA&marketType=X$/);
  assert.equal(seen.headers["Novig-Key-Id"], "kid");
  const text = stringToSign({ ts: 1700000000000, method: "GET", path: "/v3/catalog/markets", query: "league=NBA&marketType=X" });
  assert.ok(crypto.verify(null, Buffer.from(text), publicKey, Buffer.from(seen.headers["Novig-Signature"], "base64")));
});

test("Yes price is 1 - the best No bid; fair is the midpoint", () => {
  const p = priceMarket({ outcomes: [{ side: "YES", bid: { price: "0.40", qty: 50 } }, { side: "NO", bid: { price: "0.55", qty: 120 } }] });
  assert.equal(p.ask, 0.45);
  assert.equal(p.fair, 0.425);
  assert.equal(p.ask_odds, 122);
  assert.equal(p.liquidity, 1.2);
  assert.equal(toAm(0.6), -150);
  assert.equal(priceMarket({ outcomes: [{ side: "NO", bid: { price: "0.5" } }] }), null);
});

test("player names and market types", () => {
  assert.equal(playerOf({ description: "Naz Reid 0.5 DOUBLE_DOUBLE" }), "Naz Reid");
  assert.equal(playerOf({ description: "Nickeil Alexander-Walker 0.5 DOUBLE_DOUBLE" }), "Nickeil Alexander-Walker");
  assert.equal(playerOf({ description: "Donovan Clingan Double Double — Portland at Charlotte" }), "Donovan Clingan");
  assert.equal(playerOf({ description: "Donovan Clingan to record a Double-Double" }), "Donovan Clingan");
  assert.equal(playerOf({ player: { name: "Zach Edey" }, description: "x" }), "Zach Edey");
  assert.ok(isDDType("DOUBLE_DOUBLE"));
  assert.ok(!isDDType("TRIPLE_DOUBLE"));
  assert.ok(!isDDType("FIRST_HALF_DOUBLE_DOUBLE"));
});

test("novigDD finds the market type, pages markets, joins events", async () => {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  process.env.NOVIG_KEY_ID = "kid";
  process.env.NOVIG_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" });
  const m = (id, name, yesBid, noBid, ev = "e1") => ({ marketId: id, eventId: ev, status: "OPEN", description: `${name} Double Double`, startsTs: 1, outcomes: [{ side: "YES", bid: { price: String(yesBid), qty: 10 } }, { side: "NO", bid: { price: String(noBid), qty: 20 } }] });
  const routes = {
    "/v3/types/markets": ["MONEY", "SPREAD", "DOUBLE_DOUBLE", "TRIPLE_DOUBLE"],
    "/v3/catalog/markets": (u) => (u.searchParams.get("after") ? { data: [m("m2", "Wendell Carter Jr.", 0.19, 0.78, "e2")] } : { data: [m("m1", "Donovan Clingan", 0.42, 0.55)], next: "c1" }),
    "/v3/catalog/events/e1": { description: "Portland Trail Blazers at Charlotte Hornets", startsTs: 100 },
    "/v3/catalog/events/e2": { description: "Orlando Magic at Atlanta Hawks", startsTs: 200 },
  };
  const fetchImpl = async (url) => {
    const u = new URL(url); const r = routes[u.pathname];
    if (u.pathname === "/v3/catalog/markets") assert.equal(u.searchParams.get("marketType"), "DOUBLE_DOUBLE");
    return { ok: true, status: 200, json: async () => (typeof r === "function" ? r(u) : r) };
  };
  const b = await novigDD({ fetchImpl, debug: true, now: () => 50 });
  assert.deepEqual(b.market_types, ["DOUBLE_DOUBLE"]);
  assert.deepEqual(b.players.map((p) => p.player), ["Donovan Clingan", "Wendell Carter Jr."]);
  assert.equal(b.players[0].event.game, "Portland Trail Blazers at Charlotte Hornets");
  assert.equal(b.players[0].ask, 0.45);
  assert.equal(b.debug.markets, 2);
});

test("parlay multiplies Novig prices and flags same-game legs", () => {
  const out = parlay([{ ask: 0.45, fair: 0.43, event: { id: "e1" } }, { ask: 0.22, fair: 0.2, event: { id: "e2" } }]);
  assert.equal(out.ask_multiplier, 10.1);
  assert.equal(out.same_game, false);
  assert.equal(parlay([{ ask: 0.5, fair: 0.5, event: { id: "e1" } }, { ask: 0.5, fair: 0.5, event: { id: "e1" } }]).same_game, true);
});

test("matches Novig players to ESPN headshots", () => {
  const espn = { "donovan clingan": { name: "Donovan Clingan", photo: "c.png" }, "wendell carter": { name: "Wendell Carter Jr.", photo: "w.png" },
    "alperen sengun": { name: "Alperen Şengün", photo: "s.png" }, "jalen williams": { name: "Jalen Williams", photo: "j1" }, "jaylin williams": { name: "Jaylin Williams", photo: "j2" } };
  assert.equal(matchPlayer("Donovan Clingan", "", espn).photo, "c.png");
  assert.equal(matchPlayer("Wendell Carter Jr.", "", espn).photo, "w.png");
  assert.equal(matchPlayer("Alperen Şengün", "", espn).photo, "s.png");
  assert.equal(matchPlayer("Will it be", "Will Donovan Clingan record a double-double? (POR @ CHA)", espn).photo, "c.png");
  assert.equal(matchPlayer("W. Carter", "", espn).photo, "w.png");
  assert.equal(matchPlayer("J. Williams", "", espn), null); // two Williamses starting with J
});

test("drops games that already started", async () => {
  const T = 1766185200000;
  assert.equal(started(T, () => T + 1), true);
  assert.equal(started(T, () => T - 1), false);
  assert.equal(started("2026-12-19T23:00:00Z", () => Date.parse("2026-12-20T00:00:00Z")), true);
  assert.equal(started(1766185200, () => Date.parse("2026-12-20T00:00:00Z")), true); // seconds
  assert.equal(started(null), false);
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  process.env.NOVIG_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" });
  const m = (id, ev, ts) => ({ marketId: id, eventId: ev, status: "OPEN", description: `P${id} Double Double`, startsTs: ts,
    outcomes: [{ side: "YES", bid: { price: "0.4" } }, { side: "NO", bid: { price: "0.55" } }] });
  const fetchImpl = async (url) => { const u = new URL(url);
    const body = u.pathname === "/v3/types/markets" ? ["DOUBLE_DOUBLE"] : u.pathname === "/v3/catalog/markets" ? { data: [m("1", "live", T - 60000), m("2", "later", T + 3600000)] } : { startsTs: u.pathname.endsWith("live") ? T - 60000 : T + 3600000 };
    return { ok: true, status: 200, json: async () => body }; };
  const b = await novigDD({ fetchImpl, debug: true, now: () => T });
  assert.deepEqual(b.players.map((p) => p.event.id), ["later"]);
});

test("the Yes outcome id comes through, for parlay quotes", () => {
  assert.equal(priceMarket({ outcomes: [{ side: "YES", outcomeId: "y1", bid: { price: "0.40" } }, { side: "NO", outcomeId: "n1", bid: { price: "0.55" } }] }).outcome, "y1");
});

test("/api/novig?quote= turns away bad parlays", async () => {
  const { default: h } = await import("../api/novig.js");
  for (const quote of ["a", "a,a", "a,b c", Array.from({ length: 13 }, (_, i) => i).join(",")]) {
    let code; await h({ query: { quote } }, { status(c) { code = c; return this; }, json() {}, setHeader() {} });
    assert.equal(code, 400, quote);
  }
});
