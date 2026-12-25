// Which settings the site can see (names only, never values).
import { storeConfigured, allPicks } from "../lib/store.js";

export default async function handler(req, res) {
  const has = (k) => Boolean(process.env[k]);
  let tracker = storeConfigured() ? "configured" : "missing";
  if (storeConfigured()) {
    try { tracker = `ok (${(await allPicks()).length} picks)`; } catch (e) { tracker = "error: " + e.message; }
  }
  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({
    tracker,
    env: Object.fromEntries(["ODDSBLAZE_API_KEY", "SPORTSGAMEODDS_API_KEY", "PRIZEPICKSAPI_KEY", "NOVIG_KEY_ID", "NOVIG_PRIVATE_KEY", "KALSHI_API_KEY_ID", "KALSHI_PRIVATE_KEY", "POLYMARKET_KEY_ID", "POLYMARKET_SECRET_KEY", "TRACKER_KEY", "KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "REDIS_URL", "DISCORD_WEBHOOK_URL", "ALERT_PREGAME_MIN_EV", "DISCORD_PING"].map((k) => [k, has(k)])),
  });
}
