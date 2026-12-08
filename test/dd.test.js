import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBoard, ddToken } from "../lib/dd.js";

const row = (id, player, team, stat, line, tier, sides = ["more"]) =>
  ({ id, player, team, opponent: team === "SAS" ? "MEM" : "SAS", stat, line, tier, sides, period: "Full game", starts_at: "2026-12-09T02:30:00.000Z" });

test("ddToken", () => {
  assert.equal(ddToken("pp_17892786", 0.5), "17892786-o-0.5");
});

test("builds both 3-leg routes per DD player", () => {
  const rows = [
    row("pp_1", "Stephon Castle", "SAS", "Double-Double", 0.5, "demon"),
    row("pp_2", "Stephon Castle", "SAS", "Assists", 9.5, "demon"),
    row("pp_3", "Stephon Castle", "SAS", "Pts+Asts", 19.5, "goblin"),
    row("pp_4", "Stephon Castle", "SAS", "Pts+Rebs", 19.5, "goblin"),
    row("pp_5", "Stephon Castle", "SAS", "Assists", 7.5, "standard", ["more", "less"]), // wrong line, ignored
    row("pp_6", "Cedric Coward", "MEM", "Double-Double", 0.5, "demon"),
    row("pp_7", "Cedric Coward", "MEM", "Rebounds", 9.5, "demon"),
    row("pp_8", "Cedric Coward", "MEM", "Pts+Rebs", 19.5, "goblin"),
    row("pp_9", "Julian Champagnie", "SAS", "Rebounds", 9.5, "demon"), // no DD line, left out
    { ...row("pp_10", "Cedric Coward", "MEM", "Assists", 9.5, "demon"), period: "1st Quarter" }, // not full game
  ];
  const b = buildBoard(rows);
  assert.deepEqual(b.map((p) => p.player), ["Cedric Coward", "Stephon Castle"]);

  const castle = b.find((p) => p.player === "Stephon Castle");
  assert.equal(castle.legs.ast.tier, "demon");
  assert.equal(castle.routes.assists.complete, true);
  assert.equal(castle.routes.assists.link, "https://app.prizepicks.com/?projections=1-o-0.5,2-o-9.5,3-o-19.5");
  assert.equal(castle.routes.rebounds.complete, false);
  assert.equal(castle.routes.rebounds.link, null);

  const coward = b.find((p) => p.player === "Cedric Coward");
  assert.equal(coward.routes.rebounds.link, "https://app.prizepicks.com/?projections=6-o-0.5,7-o-9.5,8-o-19.5");
  assert.equal(coward.legs.ast, undefined);
});

test("api: missing key and successful load", async () => {
  delete process.env.PRIZEPICKSAPI_KEY;
  const { default: handler } = await import("../api/dd.js");
  let out, code;
  const res = { setHeader() {}, status(c) { code = c; return this; }, json(o) { out = o; } };
  globalThis.fetch = async () => ({ ok: false, status: 404 });
  await handler({}, res);
  assert.equal(code, 200);
  assert.equal(out.snapshot, true, "falls back to saved lines");
  assert.match(out.live_error, /PRIZEPICKSAPI_KEY/);
  assert.ok(out.players.some((p) => p.player === "Cedric Coward" && p.routes.rebounds.complete));

  const { ddBoard } = await import("../lib/dd.js?fresh");
  process.env.PRIZEPICKSAPI_KEY = "k";
  const seen = [];
  globalThis.fetch = async (url, opts) => {
    url = String(url);
    if (url.includes("espn.com")) return { ok: false, status: 404 };
    seen.push([new URL(url).searchParams.get("stat"), opts.headers.Authorization]);
    const stat = new URL(url).searchParams.get("stat");
    const data = stat === "Double-Double" ? [row("pp_6", "Cedric Coward", "MEM", "Double-Double", 0.5, "demon")]
      : stat === "Rebounds" ? [row("pp_7", "Cedric Coward", "MEM", "Rebounds", 9.5, "demon")]
      : stat === "Pts+Rebs" ? [row("pp_8", "Cedric Coward", "MEM", "Pts+Rebs", 19.5, "goblin")] : [];
    return { ok: true, headers: { get: (h) => (h === "X-Credits-Remaining" ? "80" : null) }, json: async () => ({ data }) };
  };
  out = await ddBoard();
  assert.equal(seen.length, 5);
  assert.ok(!out.snapshot);
  assert.ok(seen.every(([, auth]) => auth === "Bearer k"));
  assert.equal(out.credits_left, 80);
  assert.ok(seen.length === 5);
  assert.equal(out.players[0].routes.rebounds.complete, true);
});
