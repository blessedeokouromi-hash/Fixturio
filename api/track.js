// Track beacon. Two uses:
//  - /api/track?zone=<name>      ad impression beacon (legacy, logs only)
//  - /api/track?op=video&vid=<id>&act=<play|fav|unfav>[&u=<user id>]
//    video engagement event, appended to the video_events table in Supabase
//    with the service role key so RLS never blocks the write. The user id is
//    an opaque Supabase uuid passed by the page only when someone is signed
//    in; anonymous plays are stored without one.
// The insert is awaited before the response is sent: a fire-and-forget write
// gets frozen by the serverless runtime once the response ends and never lands.
const supa = require("../lib/supa");

module.exports = async (req, res) => {
  const zone = String(req.query.zone || "unknown").replace(/[^a-z]/gi, "").slice(0, 20);
  if (String(req.query.op || "") !== "video") {
    console.log(JSON.stringify({ t: "ad_impression", zone, at: new Date().toISOString(), ua: (req.headers["user-agent"] || "").slice(0, 120) }));
    return res.status(204).end();
  }
  const vid = String(req.query.vid || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  const act = String(req.query.act || "play").replace(/[^a-z]/gi, "").slice(0, 10);
  const uid = /^[0-9a-fA-F-]{8,64}$/.test(String(req.query.u || "")) ? String(req.query.u) : null;
  if (!vid || !["play", "fav", "unfav"].includes(act)) return res.status(400).json({ error: "bad video event" });
  if (supa.configured()) {
    try {
      const r = await supa.sbInsert("video_events", [{ video_id: vid, action: act, user_id: uid }]);
      if (!r.ok) console.log(JSON.stringify({ t: "video_event_failed", status: r.status }));
    } catch (e) {}
  } else {
    console.log(JSON.stringify({ t: "video_event_nodb", vid, act, at: new Date().toISOString() }));
  }
  res.status(204).end();
};
