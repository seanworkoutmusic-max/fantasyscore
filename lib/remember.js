/** Remembers a source for `ttl`. If it then fails, the last good answer is used for up to `keep`, so an outage never looks like lines being pulled. */
export async function remember(mem, key, ttl, keep, fn, now = Date.now) {
  const h = mem[key];
  if (h && now() - h.t < ttl) return h.v;
  try { const v = await fn(); mem[key] = { t: now(), v }; return v; }
  catch (e) { if (h && now() - h.t < keep) return h.v; throw e; }
}
