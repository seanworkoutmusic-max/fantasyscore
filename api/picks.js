import { allPicks, savePicks, deletePick, storeConfigured } from "../lib/store.js";
import { gradePicks } from "../lib/grade.js";

const FIELDS = ["sport", "player", "team", "opp", "position", "line", "side", "projection", "edge_pct", "hit_pct", "start", "game", "photo"];

export default async function handler(req, res) {
  if (!storeConfigured()) return res.status(503).json({ error: "Tracker database not set up (add Upstash Redis in Vercel → Storage)" });
  const key = process.env.TRACKER_KEY;
  if (req.method !== "GET" && key && req.headers["x-tracker-key"] !== key) return res.status(401).json({ error: "Tracker key required" });
  try {
    if (req.method === "GET") {
      const picks = await allPicks();
      const changed = await gradePicks(picks);
      if (changed.length) await savePicks(changed);
      picks.sort((a, b) => String(b.placed_at).localeCompare(String(a.placed_at)));
      return res.status(200).json({ picks });
    }
    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
      const now = new Date().toISOString();
      const picks = (body.picks || []).filter((p) => p && p.token && p.player && p.line != null && ["More", "Less"].includes(p.side)).slice(0, 6)
        .map((p) => ({ id: String(p.token).split("-")[0], projection_id: String(p.token).split("-")[0], token: p.token, ...Object.fromEntries(FIELDS.map((f) => [f, p[f] ?? null])),
          status: "pending", actual: null, placed_at: now }));
      await savePicks(picks);
      return res.status(200).json({ saved: picks.length });
    }
    if (req.method === "DELETE") {
      const id = new URL(req.url, "http://x").searchParams.get("id");
      if (!id) return res.status(400).json({ error: "id required" });
      await deletePick(id);
      return res.status(200).json({ deleted: id });
    }
    res.status(405).json({ error: "Method not allowed" });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}
