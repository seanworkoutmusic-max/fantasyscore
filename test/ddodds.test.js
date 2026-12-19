import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBook, buildBoard, priceParlay, ddOdds, clearCache, isDD, toAm, toDec } from "../lib/ddodds.js";

const ev = (id, away, home, odds) => ({ id, date: "2026-12-20T00:00:00Z", teams: { away: { name: away, abbreviation: away }, home: { name: home, abbreviation: home } }, odds });
const dd = (player, team, side, price, sgp = `${player}-${side}`) =>
  ({ market: "Player Double Double", name: `${player} ${side}`, price: String(price), sgp, selection: { side }, player: { name: player, team }, links: { mobile: "m://" + player } });

const feed = {
  draftkings: { events: [ev("g1", "POR", "CHA", [dd("Donovan Clingan", "POR", "Yes", "+113"), dd("Donovan Clingan", "POR", "No", "-145"), dd("Moussa Diabaté", "CHA", "Yes", "+275")]),
    ev("g2", "ORL", "ATL", [dd("Wendell Carter Jr.", "ORL", "Yes", "+377"), { market: "Player Triple Double", name: "x Yes", price: "+5000", selection: { side: "Yes" }, player: { name: "Wendell Carter Jr." } }])] },
  fanduel: { events: [ev("g1", "POR", "CHA", [dd("Donovan Clingan", "POR", "Yes", "+118"), dd("Moussa Diabaté", "CHA", "Yes", "+270")]),
    ev("g2", "ORL", "ATL", [dd("Wendell Carter Jr.", "ORL", "Yes", "+350"), dd("Wendell Carter Jr.", "ORL", "No", "-500")])] },
};

test("isDD keeps full-game double-doubles only", () => {
  assert.ok(isDD("Player Double Double"));
  assert.ok(isDD("Double-Double"));
  assert.ok(!isDD("Player Triple Double"));
  assert.ok(!isDD("1st Half Double Double"));
});

test("odds conversions", () => {
  assert.equal(toAm(toDec(270) * toDec(118)), 707);
  assert.equal(toAm(1.5), -200);
});

test("parses and merges books into one row per player", () => {
  const rows = [...parseBook("draftkings", feed.draftkings), ...parseBook("fanduel", feed.fanduel)];
  assert.equal(rows.filter((r) => r.side === "yes").length, 6); // triple-double ignored
  const board = buildBoard(rows);
  const cl = board.find((p) => p.player === "Donovan Clingan");
  assert.equal(cl.books.draftkings.yes, 113);
  assert.equal(cl.books.draftkings.no, -145);
  assert.equal(cl.books.draftkings.sgp, undefined); // not sent to the browser
  assert.deepEqual(cl.best, { book: "fanduel", price: 118 });
  assert.equal(cl.fair_est, false);
  assert.ok(cl.fair > 0.43 && cl.fair < 0.45); // +113 / -145 devigged
  const md = board.find((p) => p.player === "Moussa Diabaté");
  assert.equal(md.fair_est, true); // only Yes prices posted
  assert.equal(md.team, "CHA");
});

function mockFetch(sgpPrices) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, body: opts?.body });
    const u = new URL(url);
    if (u.hostname.endsWith(".sgp.oddsblaze.com")) {
      const book = u.hostname.split(".")[0];
      const p = sgpPrices[book];
      return p ? { ok: true, status: 200, json: async () => ({ status: 200, price: p, links: { mobile: "sgp://" + book } }) }
        : { ok: false, status: 422, json: async () => ({ status: 422, message: "Cannot be combined" }) };
    }
    const book = u.searchParams.get("sportsbook");
    return feed[book] ? { ok: true, status: 200, json: async () => feed[book] } : { ok: false, status: 404, json: async () => ({}) };
  };
  fn.calls = calls;
  return fn;
}

test("prices a cross-game parlay by multiplying each book's legs", async () => {
  process.env.ODDSBLAZE_API_KEY = "k"; clearCache();
  const f = mockFetch({});
  const board = await ddOdds({ fetchImpl: f });
  const ids = ["donovan clingan|g1", "wendell carter|g2"];
  const out = await priceParlay(ids, { board, fetchImpl: f });
  const dk = out.books.find((b) => b.book === "draftkings");
  assert.equal(dk.odds, toAm(toDec(113) * toDec(377)));
  assert.equal(dk.sgp, false);
  assert.equal(out.best.book, "draftkings");
  assert.equal(out.same_game, false);
  assert.equal(out.correlation, 1);
  assert.ok(!f.calls.some((c) => c.url.includes(".sgp.")));
  assert.equal(out.books.find((b) => b.book === "betmgm").odds, null);
});

test("prices same-game legs with the SGP endpoint and applies the books' correlation to fair", async () => {
  process.env.ODDSBLAZE_API_KEY = "k"; clearCache();
  const f = mockFetch({ draftkings: "+548" });
  const board = await ddOdds({ fetchImpl: f });
  const out = await priceParlay(["donovan clingan|g1", "moussa diabate|g1"], { board, fetchImpl: f });
  const dk = out.books.find((b) => b.book === "draftkings");
  assert.equal(dk.odds, 548);
  assert.equal(dk.sgp, true);
  assert.equal(dk.link, "sgp://draftkings");
  assert.equal(JSON.parse(f.calls.find((c) => c.url.includes("draftkings.sgp")).body).length, 2);
  const fd = out.books.find((b) => b.book === "fanduel");
  assert.equal(fd.odds, null);
  assert.equal(fd.note, "Won't combine these");
  assert.ok(out.correlation > 1); // +548 is shorter than the legs multiplied (+699), so the book treats them as positively linked
  assert.ok(out.same_game);
});

test("needs two legs", async () => {
  process.env.ODDSBLAZE_API_KEY = "k"; clearCache();
  const f = mockFetch({});
  const board = await ddOdds({ fetchImpl: f });
  await assert.rejects(priceParlay(["donovan clingan|g1"], { board, fetchImpl: f }), /at least 2/);
});
