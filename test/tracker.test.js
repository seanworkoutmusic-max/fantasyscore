import { test } from "node:test";
import assert from "node:assert/strict";
import { fantasyFromBox } from "../lib/grade.js";

const BOX = { boxscore: { players: [{ team: { abbreviation: "CIN" }, statistics: [
  { name: "passing", keys: ["completions/passingAttempts", "passingYards", "yardsPerPassAttempt", "passingTouchdowns", "interceptions"], athletes: [{ athlete: { displayName: "Joe Burrow" }, stats: ["28/40", "300", "7.5", "2", "1"] }] },
  { name: "rushing", keys: ["rushingAttempts", "rushingYards", "yardsPerRushAttempt", "rushingTouchdowns", "longRushing"], athletes: [{ athlete: { displayName: "Joe Burrow" }, stats: ["3", "12", "4", "0", "8"] }, { athlete: { displayName: "Chase Brown" }, stats: ["15", "80", "5.3", "1", "20"] }] },
  { name: "receiving", keys: ["receptions", "receivingYards", "yardsPerReception", "receivingTouchdowns", "longReception", "receivingTargets"], athletes: [{ athlete: { displayName: "Ja'Marr Chase" }, stats: ["8", "110", "13.8", "1", "40", "11"] }, { athlete: { displayName: "Chase Brown" }, stats: ["3", "20", "6.7", "0", "10", "4"] }] },
  { name: "fumbles", keys: ["fumbles", "fumblesLost", "fumblesRecovered"], athletes: [{ athlete: { displayName: "Chase Brown" }, stats: ["1", "1", "0"] }] },
] }] } };

test("box score -> PrizePicks fantasy points", () => {
  const pts = fantasyFromBox(BOX);
  assert.equal(pts["joe burrow"], 300 * 0.04 + 8 - 1 + 1.2); // 20.2
  assert.equal(pts["jamarr chase"], 8 + 11 + 6);
  assert.equal(pts["chase brown"], 8 + 6 + 3 + 2 - 1);
});

test("picks api: save, grade from ESPN, delete", async () => {
  process.env.KV_REST_API_URL = "https://redis.example"; process.env.KV_REST_API_TOKEN = "t";
  const db = {};
  globalThis.fetch = async (url, opts = {}) => {
    url = String(url);
    if (url.startsWith("https://redis.example")) {
      const [cmd, , ...a] = JSON.parse(opts.body);
      if (cmd === "HSET") for (let i = 0; i < a.length; i += 2) db[a[i]] = a[i + 1];
      if (cmd === "HDEL") delete db[a[0]];
      return { ok: true, json: async () => ({ result: cmd === "HGETALL" ? Object.entries(db).flat() : 1 }) };
    }
    if (url.includes("scoreboard")) return { ok: true, json: async () => ({ events: [{ id: "401", status: { type: { completed: true } },
      competitions: [{ competitors: [{ team: { abbreviation: "CIN" } }, { team: { abbreviation: "WSH" } }] }] }] }) };
    if (url.includes("summary")) return { ok: true, json: async () => BOX };
    throw new Error("unexpected " + url);
  };
  const { default: h } = await import("../api/picks.js");
  const call = async (method, body, q = "") => { let out, code; await h({ method, body, url: "/api/picks" + q, headers: {} }, { status(c) { code = c; return this; }, json(o) { out = o; } }); return [code, out]; };
  const start = new Date(Date.now() - 5 * 3600_000).toISOString();
  const [c1, r1] = await call("POST", { picks: [
    { token: "111-o-24.5", player: "Ja'Marr Chase", team: "CIN", line: 24.5, side: "More", projection: 23, start },
    { token: "222-o-14.5", player: "Chase Brown", team: "CIN", line: 14.5, side: "Less", projection: 15, start },
    { token: "333-o-9.5", player: "Nobody Here", team: "CIN", line: 9.5, side: "More", start },
    { token: "444-o-9.5", player: "Future Guy", team: "CIN", line: 9.5, side: "More", start: new Date(Date.now() + 3600_000).toISOString() },
  ] });
  assert.equal(c1, 200); assert.equal(r1.saved, 4);
  const [, r2] = await call("GET");
  const by = Object.fromEntries(r2.picks.map((p) => [p.player, p]));
  assert.equal(by["Ja'Marr Chase"].status, "won"); assert.equal(by["Ja'Marr Chase"].actual, 25);
  assert.equal(by["Chase Brown"].status, "lost"); // 18 > 14.5 on a Less
  assert.equal(by["Nobody Here"].status, "void");
  assert.equal(by["Future Guy"].status, "pending");
  await call("DELETE", null, "?id=444");
  const [, r3] = await call("GET");
  assert.equal(r3.picks.length, 3);
  process.env.TRACKER_KEY = "secret";
  const [c4] = await call("POST", { picks: [] });
  assert.equal(c4, 401);
  delete process.env.TRACKER_KEY;
});

test("NBA box score -> PrizePicks fantasy points", async () => {
  const { nbaFantasyFromBox } = await import("../lib/grade.js");
  const box = { boxscore: { players: [{ statistics: [{ keys: ["minutes", "points", "fieldGoalsMade-fieldGoalsAttempted", "threePointFieldGoalsMade-threePointFieldGoalsAttempted", "freeThrowsMade-freeThrowsAttempted", "rebounds", "assists", "turnovers", "steals", "blocks"],
    athletes: [{ athlete: { displayName: "Pascal Siakam" }, didNotPlay: false, stats: ["33", "38", "17-23", "3-6", "1-1", "2", "4", "1", "1", "0"] },
               { athlete: { displayName: "Jarace Walker" }, didNotPlay: true, stats: [] }] }] }] } };
  const pts = nbaFantasyFromBox(box);
  assert.equal(pts["pascal siakam"], 38 + 2 * 1.2 + 4 * 1.5 - 1 + 3);
  assert.equal(pts["jarace walker"], undefined);
});

test("NBA board end to end", async () => {
  delete process.env.SPORTSGAMEODDS_API_KEY;
  process.env.ODDSBLAZE_API_KEY = "x"; process.env.BOOKS = "draftkings";
  const ob = (n, m, l, o, u) => [{ market: m, price: o, selection: { name: n, side: "Over", line: l } }, { market: m, price: u, selection: { name: n, side: "Under", line: l } }];
  const OB = { events: [{ date: "2026-12-05T00:00:00Z", teams: { away: { abbreviation: "GSW" }, home: { abbreviation: "LAL" } }, odds: [
    ...ob("Stephen Curry", "Player Points", 27.5, "-110", "-110"), ...ob("Stephen Curry", "Player Rebounds", 4.5, "-110", "-110"),
    ...ob("Stephen Curry", "Player Assists", 5.5, "-110", "-110"), ...ob("Stephen Curry", "Player Steals", 0.5, "-150", "+120"),
    ...ob("Stephen Curry", "Player Blocks", 0.5, "+200", "-260"),
    ...ob("LeBron James", "Player Points", 24.5, "-110", "-110"),
  ] }] };
  const PP = { data: [
    { id: "9001", attributes: { stat_type: "Fantasy Score", odds_type: "standard", line_score: 44.5, description: "LAL" }, relationships: { new_player: { data: { id: "1" } } } },
    { id: "9002", attributes: { stat_type: "Fantasy Score", odds_type: "standard", line_score: 45.5, description: "GSW" }, relationships: { new_player: { data: { id: "2" } } } },
  ], included: [{ type: "new_player", id: "1", attributes: { display_name: "Stephen Curry", team: "GSW", position: "G" } },
                { type: "new_player", id: "2", attributes: { display_name: "LeBron James", team: "LAL", position: "F" } }] };
  const urls = [];
  globalThis.fetch = async (url) => { url = String(url); urls.push(url);
    if (url.includes("prizepicks.com")) return { ok: true, json: async () => PP };
    if (url.includes("espn.com")) return { ok: false, status: 404 };
    return { ok: true, json: async () => OB }; };
  const { default: h } = await import("../api/board.js?nba");
  let out; await h({ query: { sport: "nba" }, url: "/api/board?sport=nba" }, { setHeader() {}, status() { return this; }, json(o) { out = o; } });
  assert.ok(urls.some((u) => u.includes("league_id=7")) && urls.some((u) => u.includes("league=nba")));
  assert.deepEqual(out.not_offered, ["tov"]); // nobody posts turnovers here, so it isn't required
  assert.deepEqual(out.rows.map((r) => [r.player, r.team, r.opp, r.sport]), [["Stephen Curry", "GS", "LAL", "nba"]]);
  const bd = (n) => out.rows[0].breakdown.find((b) => b.stat === n).mean;
  assert.equal(bd("TO (est.)"), Math.round((0.05 * 27.5 + 0.2 * 5.5 + 0.3) * 100) / 100);
  assert.ok(Math.abs(out.rows[0].projection - (27.5 + 4.5 * 1.2 + 5.5 * 1.5 + 3 * bd("Stl") + 3 * bd("Blk") - bd("TO (est.)"))) < 0.05);
  assert.deepEqual(out.waiting.map((w) => [w.player, w.missing]), [["LeBron James", ["Reb", "Ast", "Stl", "Blk"]]]);
  assert.equal(out.games[0].key, "GS@LAL");
});
