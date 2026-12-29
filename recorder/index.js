// Runs all day on Railway: listens to Kalshi's live trades and price requests, and saves big NBA/NFL combos for the Sharp Combos tab.
// It only reads. It never asks for a quote, accepts one, or places an order.
// Variables: KALSHI_API_KEY_ID, KALSHI_PRIVATE_KEY, KV_REST_API_URL, KV_REST_API_TOKEN (same values as Vercel). ODDSBLAZE_API_KEY turns on Move, the sportsbooks' change after a bet. Optional: COMBO_MIN_DOLLARS (250), COMBO_MIN_WIN (5000), COMBO_SHOW_DOLLARS (500).
import WebSocket from "ws";
import { loadKalshiKey, kalshiSign, kalshiConfigured, kalshiGet } from "../lib/kalshi.js";
import { pipe, storeConfigured } from "../lib/store.js";
import { Tracker } from "../lib/combos.js";
import { BookLines } from "../lib/booklines.js";
import { WeekLog } from "../lib/weeklog.js";
import { weekPoints } from "../lib/matchup.js";

const PATH = "/trade-api/ws/v2", URL_ = process.env.KALSHI_WS || "wss://external-api-ws.kalshi.com" + PATH;
const missing = [...(kalshiConfigured() ? [] : ["KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY"]), ...(storeConfigured() ? [] : ["KV_REST_API_URL and KV_REST_API_TOKEN"])];
if (missing.length) { console.error(`Missing in Railway → Variables: ${missing.join(", ")}`); process.exit(1); }
const key = loadKalshiKey(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const lines = new BookLines({ key: (process.env.ODDSBLAZE_API_KEY || "").trim() }); if (!lines.on) console.log("No ODDSBLAZE_API_KEY, so Move is off");
const tracker = new Tracker({ get: (p) => kalshiGet(p), store: pipe, lines, min: Number(process.env.COMBO_MIN_DOLLARS) || 250, minWin: Number(process.env.COMBO_MIN_WIN) || 5000, show: Number(process.env.COMBO_SHOW_DOLLARS) || 500 });
await tracker.load();
console.log(`Loaded ${tracker.open.size} open bets and ${Object.keys(tracker.who).length} bettors`);

/** One connection per feed, so the very busy price request feed can't hold up trades. */
function listen(channel, onMessage) {
  let wait = 1000;
  const connect = () => {
    const ts = String(Date.now()); let last = Date.now(), over = false;
    const ws = new WebSocket(URL_, { headers: { "KALSHI-ACCESS-KEY": process.env.KALSHI_API_KEY_ID.trim(), "KALSHI-ACCESS-TIMESTAMP": ts, "KALSHI-ACCESS-SIGNATURE": kalshiSign(ts, "GET", PATH, key) } });
    const again = (why) => { if (over) return; over = true; clearInterval(watch); ws.terminate(); console.log(`${channel}: ${why}, reconnecting in ${wait / 1000}s`); setTimeout(connect, wait); wait = Math.min(wait * 2, 60_000); };
    const watch = setInterval(() => { if (Date.now() - last > 60_000) again("went quiet"); }, 15_000);
    ws.on("open", () => { console.log(`${channel}: connected`); ws.send(JSON.stringify({ id: 1, cmd: "subscribe", params: { channels: [channel] } })); });
    ws.on("message", (data) => {
      last = Date.now();
      if (data.subarray(0, 40).includes('"error"')) { const e = String(data).slice(0, 300); console.error(`${channel}: Kalshi said ${e}`); return again("got an error"); }
      wait = 1000; try { onMessage(data); } catch (e) { console.error(channel, e.message); }
    });
    ws.on("error", (e) => again(e.message)); ws.on("close", (c) => again(`closed (${c})`));
  };
  connect();
}
listen("trade", (d) => { if (d.includes("KXMVE")) { const m = JSON.parse(d); if (m.type === "trade") tracker.onTrade(m.msg); } else tracker.seen.trades++; });
listen("communications", (d) => { if (d.includes('"rfq_deleted"')) tracker.onRfqClosed(JSON.parse(d).msg); }); // most messages are new requests, which aren't needed

/** Repeats a job, never overlapping itself. A failure is logged and tried again next time. */
async function every(ms, name, fn) { for (;;) { await sleep(ms); try { await fn(); } catch (e) { console.error(`${name}: ${e.message}`); } } }
every(1000, "sweep", () => tracker.sweep());
every(2000, "look up", () => tracker.lookUp());
every(30_000, "save bets", () => tracker.saveBets());
every(60_000, "bettors", () => tracker.savePeople());
sleep(60_000).then(() => tracker.carryIn()).then((n) => console.log(`Took over ${n} smaller open bets`)).catch((e) => console.error("take over:", e.message)); // the old copy stops a little after this one starts
every(3 * 60_000, "moves", () => tracker.checkMoves());
every(10 * 60_000, "results", () => tracker.settle());
every(4 * 60_000, "save", async () => { await tracker.saveState(); console.log(JSON.stringify(tracker.seen)); });
// My Matchup's graph: NFL projections hourly and live points during games.
const site = async (path) => { const r = await fetch((process.env.SITE_URL || "https://www.evterminal.app") + path, { signal: AbortSignal.timeout(60_000) }); if (!r.ok) throw new Error(`${path.split("?")[0]}: HTTP ${r.status}`); return r.json(); };
const week = new WeekLog({ store: pipe, points: (s, w) => weekPoints(s, w).catch(() => site(`/api/matchup?season=${s}&week=${w}`)), lines: () => site("/api/fantasy") });
every(60_000, "week log", async () => { let note = "ok"; try { await week.tick(); } catch (e) { note = e.message; throw e; } finally { await pipe([["SET", "fs:wl:note", JSON.stringify({ t: Date.now(), note: String(note).slice(0, 200) }), "EX", "86400"]]).catch(() => null); } });
sleep(20_000).then(() => tracker.saveState()).catch((e) => console.error(e.message)); // so the site knows it's on right away
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, async () => { await Promise.allSettled([tracker.saveBets(), tracker.savePeople(), tracker.saveState(), tracker.carryOut()]); process.exit(0); });
