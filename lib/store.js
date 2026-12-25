// Tracked picks in Upstash Redis (free; add it in Vercel → Storage → Upstash Redis). One hash: id -> JSON.
const URL_ = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const KEY = "fs:picks";

export const storeConfigured = () => Boolean(URL_() && TOKEN());

export async function redis(...cmd) {
  const r = await fetch(URL_(), { method: "POST", headers: { Authorization: `Bearer ${TOKEN()}`, "Content-Type": "application/json" }, body: JSON.stringify(cmd), signal: AbortSignal.timeout(6000) });
  const d = await r.json();
  if (!r.ok || d.error) throw new Error(`Redis: ${d.error || r.status}`);
  return d.result;
}

export async function allPicks() {
  const flat = (await redis("HGETALL", KEY)) || [];
  const out = [];
  for (let i = 0; i < flat.length; i += 2) {
    try { out.push(JSON.parse(flat[i + 1])); } catch { /* skip bad row */ }
  }
  return out;
}
export async function savePicks(picks) {
  if (!picks.length) return;
  await redis("HSET", KEY, ...picks.flatMap((p) => [p.id, JSON.stringify(p)]));
}
export const deletePick = (id) => redis("HDEL", KEY, id);
/** Several commands in one request. */
export async function pipe(cmds) {
  if (!cmds.length) return [];
  const r = await fetch(URL_().replace(/\/$/, "") + "/pipeline", { method: "POST", headers: { Authorization: `Bearer ${TOKEN()}`, "Content-Type": "application/json" }, body: JSON.stringify(cmds), signal: AbortSignal.timeout(6000) });
  const d = await r.json(); if (!r.ok || !Array.isArray(d)) throw new Error(`Redis: ${d?.error || r.status}`);
  return d.map((x) => x.result ?? null);
}
