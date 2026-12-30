import test from "node:test";
import assert from "node:assert/strict";
import { settings, pick, messageOf, alertPregame, hello, pingOf } from "../lib/alerts.js";

const url = "https://discord.com/api/webhooks/123456789012345678/abc-DEF_ghi", env = { DISCORD_WEBHOOK_URL: url };
const row = (x = {}) => ({ id: `2026-12-24|Houston Texans|Philadelphia Eagles|woody marks|Player Receptions|${x.line ?? 2.5}|${x.side || "over"}`, league: "nfl", player: "Woody Marks", team: "HOU", prop: "receptions", line: 2.5, side: "over", price: 320, fair_odds: 150, ev: 0.52, n: 4, lines: { fanduel: 3.5 },
  books: { draftkings: 140, fanduel: 210 }, link: "https://fanatics.onelink.me/5kut?x=1", game: { away: "HOU", home: "PHI", start: new Date(1e12 + 9e6).toISOString() }, ...x });
function fake(status = () => 200) {
  const db = new Map(), sent = [], clock = { t: 1e12 };
  const redis = async (c, k, v, ...o) => c === "EXISTS" ? +db.has(k) : c === "GET" ? db.get(k) ?? null : c === "DEL" ? +db.delete(k) : o.includes("NX") && db.has(k) ? null : (db.set(k, v), "OK");
  return { db, sent, clock, o: { env, redis, ready: () => true, faces: async () => ({ "woody marks": { photo: "https://x/y.png" } }), now: () => clock.t, fetchImpl: async (u, r) => { const body = JSON.parse(r.body), s = status(body, sent.length); sent.push({ u, body, s }); return { ok: s < 300, status: s }; } } };
}

test("settings: 40% and @everyone unless changed; only real webhook links", () => {
  assert.deepEqual([settings(env).min, settings(env).ping, settings(env).url], [0.4, "everyone", url]);
  assert.equal(settings({ DISCORD_WEBHOOK_URL: "https://evil.com/api/webhooks/1/a" }).url, null);
  assert.equal(settings({ ...env, ALERT_PREGAME_MIN_EV: "25%" }).min, 0.25);
  assert.deepEqual(pingOf(settings({ ...env, DISCORD_PING: "<@&123456789012345678>" }).ping).allowed, { parse: [], roles: ["123456789012345678"] });
  assert.equal(pingOf("none").text, "");
});
test("picks pregame bets over the bar with 3+ books, one line per prop; never live or started ones", () => {
  const rows = [row(), row({ line: 3.5, ev: 0.9 }), row({ ev: 0.39, side: "under" }), row({ n: 2, id: "a|b|c|d|e|1|over" }), row({ id: "a|b|c|q|e|1|over", game: { live: true, start: new Date(2e12).toISOString() } }), row({ id: "a|b|c|z|e|1|over", game: { start: new Date(1e11).toISOString() } })];
  assert.deepEqual(pick({ rows }, 0.4, 1e12).map((r) => r.ev), [0.9]); assert.equal(pick({ rows, live: true }, 0.4, 1e12).length, 0);
});
test("a bet pings once, after two separate reads, and again only when clearly better", async () => {
  const f = fake(), at = (u, x) => [{ rows: [row(x)], updated_at: u }];
  assert.deepEqual(await alertPregame(at("1"), f.o), { sent: 0, waiting: 1 });
  assert.deepEqual(await alertPregame(at("1"), f.o), { sent: 0, waiting: 1 }); // same read again
  assert.equal((await alertPregame(at("2"), f.o)).sent, 1);
  assert.deepEqual(await alertPregame(at("3", { ev: 0.6 }), f.o), { sent: 0, waiting: 0 });
  f.db.delete([...f.db.keys()].find((k) => k.includes("lock"))); // it lasts 50 seconds
  assert.equal((await alertPregame(at("4", { ev: 0.63 }), f.o)).sent, 1);
  const { body } = f.sent[0]; assert.equal(f.sent.length, 2);
  assert.match(body.content, /^@everyone \*\*\+52% EV\*\* · Woody Marks 3\+ receptions \+320$/);
  assert.equal(body.embeds[0].thumbnail.url, "https://x/y.png"); assert.equal(body.embeds[0].url, row().link); assert.match(body.embeds[0].description, /<t:1000009000:f>/);
  assert.match(body.embeds[0].fields[3].value, /DraftKings \*\*\+140\*\* · FanDuel \*\*\+210\*\* \(at 4\+\)/);
});
test("buttons are dropped if Discord refuses them; a failed send is tried again", async () => {
  const d = [{ rows: [row()], updated_at: "2" }], go = async (f) => { await alertPregame([{ ...d[0], updated_at: "1" }], f.o); return alertPregame(d, f.o); };
  const a = fake((b) => (b.components ? 400 : 200)); assert.equal((await go(a)).sent, 1); assert.equal(a.sent.length, 2);
  const b = fake((_, i) => (i ? 200 : 500)); await assert.rejects(go(b), (e) => /HTTP 500/.test(e.message) && !e.message.includes("webhooks")); assert.equal((await alertPregame(d, b.o)).sent, 1);
});
test("names can't ping or format; several bets share one message; nothing runs without a webhook", async () => {
  const m = messageOf([{ r: row({ player: "@everyone **x**" }) }, { r: row() }], "none"); assert.ok(!/(^|[^\\])@everyone/.test(m.content)); assert.deepEqual(m.allowed_mentions, { parse: [] }); assert.match(m.content, /and 1 more$/); assert.equal(m.embeds.length, 2);
  const f = fake(); assert.deepEqual(await alertPregame([{ rows: [row()] }], { ...f.o, env: {} }), { sent: 0, waiting: 0 }); assert.equal(f.sent.length, 0);
});
test("the connected message goes out once per webhook, without a ping", async () => {
  const f = fake(); assert.equal(await hello(f.o), true); assert.equal(await hello(f.o), false); assert.equal(f.sent.length, 1); assert.deepEqual(f.sent[0].body.allowed_mentions, { parse: [] });
});
test("only NFL bets are sent", async () => {
  const f = fake(), read = (t) => [{ updated_at: t, rows: [row({ league: "nba" })] }]; await alertPregame(read("a"), f.o); assert.deepEqual(await alertPregame(read("b"), f.o), { sent: 0, waiting: 0 }); assert.equal(f.sent.length, 0);
  await hello(f.o); assert.match(f.sent[0].body.embeds[0].description, /^Pregame NFL bets/);
});
