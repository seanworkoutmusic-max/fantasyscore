// Discord alerts for pregame +EV bets. Settings (Vercel → Environment Variables):
//   DISCORD_WEBHOOK_URL   the channel's webhook. Keep it secret: anyone who has it can post there.
//   ALERT_PREGAME_MIN_EV  optional, in percent. 40 unless set.
//   DISCORD_PING          optional: everyone (default), here, a role ID, or none.
import { createHash } from "node:crypto";
import { redis as store, storeConfigured } from "./store.js";
import { players as espnPlayers } from "./espn.js";
import { normName } from "./model.js";

/** true = nothing is sent to Discord, from the timer or the EV page. Set it to false to turn alerts back on. */
export const PAUSED = false;
/** The leagues that send alerts. Add "nba" to bring basketball back. */
export const ALERT_LEAGUES = ["nfl"];

const SITE = "https://www.evterminal.app", GREEN = 0x34d399, KEEP = 5 * 86400; // seconds a bet is remembered, so it pings once
const BETTER = 0.1; // the same prop only pings again once its EV is 10 points higher than last time
const NAME = { draftkings: "DraftKings", fanduel: "FanDuel", betmgm: "BetMGM", caesars: "Caesars", "hard-rock": "Hard Rock", betrivers: "BetRivers", thescore: "theScore" };
const am = (n) => (n > 0 ? "+" : "") + n, clean = (s) => String(s ?? "").replace(/([\\*_~`|>[\]()#@])/g, "\\$1");

export function settings(env = process.env) {
  const url = (env.DISCORD_WEBHOOK_URL || "").trim(), min = parseFloat(env.ALERT_PREGAME_MIN_EV), ping = (env.DISCORD_PING || "everyone").trim().replace(/^@|^<@&|>$/g, "").toLowerCase();
  return { url: /^https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[\w-]+$/.test(url) ? url : null, set: Boolean(url), min: min > 0 ? (min < 1 ? min : min / 100) : 0.4, ping };
}
/** The ping text, and permission for that ping only, so nothing else in a message can ping anyone. */
export const pingOf = (p) => /^\d{15,22}$/.test(p) ? { text: `<@&${p}>`, allowed: { parse: [], roles: [p] } } : p === "here" || p === "everyone" ? { text: "@" + p, allowed: { parse: ["everyone"] } } : { text: "", allowed: { parse: [] } };

export const betName = (r) => r.side === "over" ? (r.prop === "touchdowns" && r.line === 0.5 ? "Anytime TD" : `${Math.ceil(r.line)}+ ${r.prop}`) : `Under ${r.line} ${r.prop}`;
/** One prop for one player on one side. 3+ and 4+ receptions count as the same thing, so a run of lines pings once. */
export const groupOf = (r) => { const p = r.id.split("|"); return [...p.slice(0, 5), r.side].join("|"); };

/** Rows worth a ping, best line of each prop first. */
export function pick(d, min, now = Date.now()) {
  const best = new Map();
  for (const r of d.rows || []) if (!d.live && !r.game?.live && Date.parse(r.game?.start) > now && r.ev >= min && r.n >= 3 && !(best.get(groupOf(r))?.ev >= r.ev)) best.set(groupOf(r), r);
  return [...best.values()].sort((a, b) => b.ev - a.ev);
}

export function embedOf(r, { photo = null } = {}) {
  const g = r.game, at = Math.floor(Date.parse(g.start) / 1000);
  const books = Object.entries(r.books).map(([b, o]) => `${NAME[b] || b} **${am(o)}**${r.lines?.[b] != null ? ` (at ${r.side === "over" ? Math.ceil(r.lines[b]) + "+" : "U" + r.lines[b]})` : ""}`).join(" · ");
  return {
    author: { name: `${r.league.toUpperCase()} · PREGAME` }, color: GREEN,
    title: `${clean(r.player)} ${clean(betName(r))}`.slice(0, 250), url: r.link || SITE + "/ev",
    description: `**${clean(`${g.away} @ ${g.home}`)}** · <t:${at}:f> (<t:${at}:R>)`, // Discord shows this in each person's own time zone
    fields: [{ name: "EV", value: `**+${(r.ev * 100).toFixed(1)}%**`, inline: true }, { name: "Fanatics", value: `**${am(r.price)}**`, inline: true }, { name: "Fair", value: am(r.fair_odds), inline: true }, { name: "Other books", value: (books || "–").slice(0, 1000) }],
    ...(photo ? { thumbnail: { url: photo } } : {}),
    footer: { text: "A gap this big can mean news Fanatics hasn't caught up to. Check the player's status before you bet." }, timestamp: new Date().toISOString(),
  };
}
export function messageOf(items, ping) {
  const p = pingOf(ping), top = items[0].r, one = items.length === 1;
  const buttons = [...items.filter((x) => x.r.link && x.r.link.length <= 512).slice(0, 4).map((x) => ({ type: 2, style: 5, label: (one ? "Bet at Fanatics" : `Bet ${x.r.player}`).slice(0, 80), url: x.r.link })), { type: 2, style: 5, label: "Open +EV Terminal", url: SITE + "/ev" }];
  return { username: "+EV Terminal", avatar_url: SITE + "/logos/diamond-512.png", content: `${p.text} **+${(top.ev * 100).toFixed(0)}% EV** · ${clean(top.player)} ${clean(betName(top))} ${am(top.price)}${one ? "" : ` and ${items.length - 1} more`}`.trim(),
    allowed_mentions: p.allowed, embeds: items.map((x) => embedOf(x.r, x)), components: [{ type: 1, components: buttons }] };
}

async function post(url, body, fetchImpl) {
  const send = (b) => fetchImpl(url + "?wait=true&with_components=true", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b), signal: AbortSignal.timeout(6000) });
  let r = await send(body);
  if (r.status === 400 && body.components) { const { components, ...rest } = body; r = await send(rest); } // the bet link is on the title too, so buttons are optional
  if (!r.ok) throw new Error("Discord said HTTP " + r.status); // never the URL: it's a secret
}

/** Sends what's new. A bet has to be in two separate reads of the odds, so a glitch doesn't ping anyone.
 *  Returns { sent, waiting }: waiting is how many still need that second read. */
export async function alertPregame(results, { env = process.env, fetchImpl = fetch, redis = store, ready = storeConfigured, faces = espnPlayers, now = Date.now } = {}) {
  const s = settings(env); if (!s.url || !ready()) return { sent: 0, waiting: 0 };
  const hot = results.flatMap((d) => pick(d, s.min, now()).filter((r) => ALERT_LEAGUES.includes(r.league)).map((r) => ({ r, read: d.updated_at }))), go = []; let waiting = 0;
  for (const x of hot.slice(0, 25)) {
    const g = groupOf(x.r), last = await redis("GET", "fs:pre:sent:" + g); if (last != null && x.r.ev < Number(last) + BETTER) continue;
    const seen = "fs:pre:seen:" + g; if (await redis("SET", seen, x.read, "NX", "EX", "1800")) { waiting++; continue; }
    if ((await redis("GET", seen)) === x.read) { waiting++; continue; }
    if (await redis("SET", "fs:pre:lock:" + g, "1", "NX", "EX", "50")) { await redis("SET", "fs:pre:sent:" + g, String(x.r.ev), "EX", String(KEEP)); go.push({ ...x, g, last }); } // only one server gets to send it
  }
  let sent = 0;
  for (let i = 0; i < go.length; i += 5) {
    const part = go.slice(i, i + 5);
    try {
      for (const lg of new Set(part.map((x) => x.r.league))) { const f = await faces(part.filter((x) => x.r.league === lg).map((x) => x.r.team), lg).catch(() => ({})); for (const x of part) if (x.r.league === lg) x.photo = f[normName(x.r.player)]?.photo || null; }
      await post(s.url, messageOf(part, s.ping), fetchImpl); sent += part.length;
    } catch (e) { await Promise.all(part.flatMap((x) => [redis("DEL", "fs:pre:lock:" + x.g), x.last != null ? redis("SET", "fs:pre:sent:" + x.g, x.last, "EX", String(KEEP)) : redis("DEL", "fs:pre:sent:" + x.g)].map((p) => p.catch(() => {})))); throw e; } // try again next time
  }
  return { sent, waiting };
}

/** A one-time message for each webhook and setting, with no ping, so you can see what's on. */
export async function hello({ env = process.env, fetchImpl = fetch, redis = store, ready = storeConfigured } = {}) {
  const s = settings(env); if (!s.url || !ready()) return false;
  const k = "fs:alert:hello:" + createHash("sha256").update(`${s.url}|pregame|${s.min}|${s.ping}|${ALERT_LEAGUES}`).digest("hex").slice(0, 16);
  if (!(await redis("SET", k, "1", "NX"))) return false;
  const who = pingOf(s.ping).text;
  try {
    await post(s.url, { username: "+EV Terminal", avatar_url: SITE + "/logos/diamond-512.png", allowed_mentions: { parse: [] }, embeds: [{ color: GREEN, title: "Pregame +EV alerts are on", url: SITE + "/ev",
      description: `Pregame ${ALERT_LEAGUES.map((x) => x.toUpperCase()).join(" and ")} bets at Fanatics worth **${+(s.min * 100).toFixed(1)}%+ EV** will show up here${who ? ` and ping ${/^@/.test(who) ? "`" + who + "`" : who}` : ""}.`, footer: { text: "Live alerts are off. Each prop pings once, and again only if its EV climbs 10 points." } }] }, fetchImpl);
  } catch (e) { await redis("DEL", k).catch(() => {}); throw e; }
  return true;
}

// A test ping needs a one-time code. Only its hash is here, because this repo is public, and each code works once.
const TEST_CODE = "2bf2d63a7af6fd3e574871e0c520ffad3dd53907bff9f3f7b88b3d0ad008c7ab";
export async function testPing(code, { env = process.env, fetchImpl = fetch, redis = store, ready = storeConfigured } = {}) {
  const s = settings(env); if (!s.url || !ready() || createHash("sha256").update(String(code)).digest("hex") !== TEST_CODE) return false;
  if (!(await redis("SET", "fs:alert:test:" + TEST_CODE.slice(0, 16), "1", "NX"))) return false;
  const p = pingOf(s.ping);
  await post(s.url, { username: "+EV Terminal", avatar_url: SITE + "/logos/diamond-512.png", content: `${p.text} **Test ping**`.trim(), allowed_mentions: p.allowed, embeds: [{ color: GREEN, author: { name: "TEST · NOT A REAL BET" }, title: "Sample Player 3+ receptions", url: SITE + "/ev", description: "**HOU 7 @ PHI 7** · has 1 so far",
    fields: [{ name: "EV", value: "**+53.8%**", inline: true }, { name: "Fanatics", value: "**+320**", inline: true }, { name: "Fair", value: "+173", inline: true }], footer: { text: "Pings are working. Real alerts look like this, with a link to the bet." } }], components: [{ type: 1, components: [{ type: 2, style: 5, label: "Open +EV Terminal", url: SITE + "/ev" }] }] }, fetchImpl);
  return true;
}
