// Admin API for the site's advertising settings. GET and POST BOTH require the
// ADMIN_TOKEN environment variable, so the dashboard shows nothing to a visitor.
// The public ad loader reads a sanitized, ads-only feed from /api/track?op=cfg.
// Phase 0 of the pre-launch audit: settings are saved to the admin_settings
// table in Supabase instead of committing ads.json to the repository, so
// saving no longer redeploys the site. The token is compared in constant time
// and attempts are rate limited. The static /ads.json file stays as the
// fallback config that ads.js reads while the table is empty or the service
// key is not yet set on Vercel.
const supa = require("../lib/supa");

module.exports = async (req, res) => {
  try {
    const tokenOk = () => {
      const t = String(req.headers["x-admin-token"] || "");
      return !!process.env.ADMIN_TOKEN && supa.sameToken(t, process.env.ADMIN_TOKEN);
    };
    if (req.method === "GET" && !tokenOk()) {
      const over = await supa.hitRate("adminfail", supa.clientIp(req), 10, 900);
      return res.status(over ? 429 : 401).json({ error: over ? "Too many attempts. Wait 15 minutes." : "Admin token missing or wrong." });
    }
    if (req.method === "GET" && req.query.op === "videos") {
      if (!supa.configured()) return res.status(200).json({ connected: false });
      try {
        const r = await supa.sbSelect("admin_settings", { select: "config", id: "eq.1", limit: "1" });
        const cfg = r.ok && Array.isArray(r.data) && r.data[0] ? r.data[0].config : null;
        return res.status(200).json({ connected: true, video: (cfg && cfg.video) || { hidden: [], featured: [], broken: [] } });
      } catch (e) {
        return res.status(200).json({ connected: false, error: "Could not read the video settings." });
      }
    }

    if (req.method === "GET") {
      if (!supa.configured()) return res.status(200).json({ connected: false });
      try {
        const r = await supa.sbSelect("admin_settings", { select: "config", id: "eq.1", limit: "1" });
        const cfg = r.ok && Array.isArray(r.data) && r.data[0] ? r.data[0].config : null;
        return res.status(200).json({ connected: true, config: cfg });
      } catch (e) {
        return res.status(200).json({ connected: false, error: "Could not read the ad settings." });
      }
    }

    if (req.method !== "POST") return res.status(405).json({ error: "Use GET or POST" });
    if (!supa.configured()) return res.status(503).json({ error: "Server not connected yet: add SUPABASE_SERVICE_ROLE_KEY in Vercel settings." });

    const t = String(req.headers["x-admin-token"] || "");
    if (!process.env.ADMIN_TOKEN || !supa.sameToken(t, process.env.ADMIN_TOKEN)) {
      return res.status(401).json({ error: "Admin token missing or wrong." });
    }
    if (await supa.hitRate("admin", supa.clientIp(req), 10, 900)) {
      return res.status(429).json({ error: "Too many attempts. Wait 15 minutes." });
    }

    const body = typeof req.body === "string" ? req.body : JSON.stringify(req.body || null);
    let cfg;
    try { cfg = JSON.parse(body); } catch (e) { return res.status(400).json({ error: "The settings are not valid JSON." }); }
    if (!cfg || typeof cfg.enabled !== "boolean") return res.status(400).json({ error: 'Settings must include "enabled": true or false.' });

    // Video management: hidden / featured / broken video ids. Merged into the
    // same settings row under config.video so the next daily build applies it.
    if (req.query.op === "videos") {
      const v = cfg.video || {};
      const arr = (x) => Array.isArray(x) ? x.map(s => String(s).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80)).filter(Boolean) : null;
      const hidden = arr(v.hidden), featured = arr(v.featured), broken = arr(v.broken);
      if (!hidden || !featured || !broken) return res.status(400).json({ error: "Video settings need hidden, featured and broken arrays." });
      if (hidden.length + featured.length + broken.length > 500) return res.status(400).json({ error: "Too many video ids stored." });
      try {
        const cur = await supa.sbSelect("admin_settings", { select: "config", id: "eq.1", limit: "1" });
        const base = cur.ok && Array.isArray(cur.data) && cur.data[0] ? cur.data[0].config : {};
        base.video = { hidden, featured, broken };
        const put = await supa.sbRpc("save_admin_settings", { p_config: base });
        if (!put.ok) return res.status(502).json({ error: "Could not save the video settings. Try again shortly." });
        return res.status(200).json({ ok: true, note: "Saved. Videos update on the next daily build." });
      } catch (e) {
        return res.status(502).json({ error: "Could not save the video settings." });
      }
    }

    const put = await supa.sbRpc("save_admin_settings", { p_config: cfg });
    if (!put.ok) return res.status(502).json({ error: "Could not save the settings. Try again shortly." });
    return res.status(200).json({ ok: true, note: "Saved. The change reaches visitors within minutes; no redeploy needed." });
  } catch (e) {
    res.status(502).json({ error: "Could not save the settings." });
  }
};
