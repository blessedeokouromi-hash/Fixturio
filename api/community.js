// Community booking-code board ("Community slips") + community room.
// Slips are posted by signed-in users only. Fixturio cannot look inside a
// booking code, so nothing here is verified and nothing is ever shown as
// guaranteed. Phase 0 of the pre-launch audit: posts, comments and room
// messages live in Supabase tables (community_posts, community_comments,
// community_chat) instead of community.json in the public repository, so a
// post no longer commits to the repo, never redeploys the site, and two
// people posting at the same moment can no longer lose each other's data.
// GET   -> { posts:[...], chat:[...] }   (posts with 3+ reports hidden)
// POST  { token, action:"post",    code, games, odds, note?, bookmaker? }
// POST  { token, action:"like",    id }
// POST  { token, action:"comment", id, text }
// POST  { token, action:"chat",    text }
// POST  { token, action:"delete",  id }                      (own slip only)
// POST  { token, action:"delcomment", id, cid }              (own only)
// POST  { token, action:"delchat",  mid }                    (own only)
// POST  { token, action:"report"|"reportc"|"reportm", id/cid/mid }
// Admin may delete anything with the x-admin-token header.
// All write actions are rate limited per IP. While SUPABASE_SERVICE_ROLE_KEY
// is not yet set on Vercel, GET still reads the last saved community.json so
// visitors see the board; writes answer with a friendly upgrade notice.
const supa = require("../lib/supa");

// ---- Booking-code verification (Dec 1 2026) ----
// Every slip posted to the board is loaded on its own bookmaker through the
// bet-code service (the same /view the View Bet Slip tool uses). A code that
// does not load there is not a real code, so the post is refused. Costs one
// upstream credit per slip post; costs the poster nothing.
const MBC_BASE = "https://api.managebetcodes.app/v1";
function mbcKey() {
  return (process.env.MBC_API_KEY || "").trim().replace(/^["']+|["']+$/g, "").trim();
}
async function verifyCode(code, bkey) {
  if (!mbcKey()) return { ok: true, skipped: true }; // service not connected: nothing to check against
  let r;
  try {
    r = await fetch(MBC_BASE + "/view?code=" + encodeURIComponent(code) + "&bookmaker=" + encodeURIComponent(bkey), {
      headers: { "X-API-Key": mbcKey(), "Content-Type": "application/json" },
      signal: AbortSignal.timeout(25000)
    });
  } catch (e) {
    return { ok: false, message: "The code checker is not reachable right now. Try posting again in a moment." };
  }
  if (r.ok) {
    let d = null;
    try { d = await r.json(); } catch (e) {}
    if (d && typeof d === "object" && d.data && typeof d.data === "object") d = d.data;
    const sels = d && Array.isArray(d.selections) ? d.selections : null;
    const od = d && d.total_odds != null ? parseFloat(d.total_odds) : NaN;
    return { ok: true, games: sels && sels.length ? sels.length : null, odds: !isNaN(od) && od > 0 ? od : null };
  }
  const msg = await r.text().catch(function () { return ""; });
  if (r.status === 402 || r.status === 429) return { ok: false, message: "The code checker's daily credits are used up. Try posting again after the credits reset." };
  if (r.status >= 500) return { ok: false, message: "The code checker is having trouble right now. Try posting again in a moment." };
  // Any other refusal (4xx) means the code is not real on that bookmaker.
  let hint = "";
  try { const j = JSON.parse(msg); const m = j && j.detail && j.detail.error && j.detail.error.message; if (typeof m === "string" && m) hint = " " + m; } catch (e) {}
  return { ok: false, message: "That code could not be verified on " + (bkey || "that bookmaker") + ", so it was not posted. Only real booking codes can go on the board." + hint };
}

const BANNED = /guarantee|100\s?%|sure\s?win|sure\s?game|fixed\s?match|fixed\s?game|banker\s?of\s?the\s?day/i;

function nameOf(me) { return String(me.email).split("@")[0].slice(0, 20); }
function cleanName(v) {
  const n = String(v || "").replace(/[<>\u0000-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, 30);
  if (n.length < 2 || BANNED.test(n)) return null;
  return n;
}
// Display names and photos live in one admin_settings row (id 2) so no new
// tables are needed; the service key reads and rewrites the whole blob.
async function extRead() {
  try {
    const r = await supa.sbSelect("admin_settings", { select: "config", id: "eq.2", limit: "1" });
    if (r.ok && Array.isArray(r.data) && r.data[0] && r.data[0].config && typeof r.data[0].config === "object") return r.data[0].config;
  } catch (e) {}
  return {};
}
async function extWrite(ext) {
  try { await supa.sbInsert("admin_settings", [{ id: 2, config: ext }], true); } catch (e) {}
}
async function nameFor(me) {
  try { const ext = await extRead(); const x = ext[String(me.id)]; if (x && x.n) return x.n; } catch (e) {}
  return nameOf(me);
}
function todayUTC() { return new Date().toISOString().slice(0, 10); }
function dayStart() { return todayUTC() + "T00:00:00Z"; }
function newId() { return Math.random().toString(36).slice(2, 10) + Date.now().toString(36); }
function monthAgo() { return new Date(Date.now() - 30 * 864e5).toISOString(); }

// Best-effort housekeeping: rows older than 30 days leave the tables.
function pruneOld() {
  supa.sbDelete("community_posts", { created: "lt." + monthAgo() }).catch(function () {});
  supa.sbDelete("community_comments", { created: "lt." + monthAgo() }).catch(function () {});
  supa.sbDelete("community_chat", { created: "lt." + monthAgo() }).catch(function () {});
}

module.exports = async (req, res) => {
  const host = req.headers.host;
  try {
    if (req.method === "GET") {
      let posts = [], chat = [], follows = [], profiles = [], ext = {};
      if (supa.configured()) {
        try {
          let pr = await supa.sbSelect("community_posts", {
            select: "id,uid,name,code,games,odds,note,bk,likes,reports,created,kind,title,body,cat,mj,ver",
            created: "gte." + monthAgo(), reports: "lt.3", order: "created.desc", limit: "100"
          });
          if (!pr.ok) pr = await supa.sbSelect("community_posts", {
            select: "id,uid,name,code,games,odds,note,bk,likes,reports,created,kind,title,body,cat,mj",
            created: "gte." + monthAgo(), reports: "lt.3", order: "created.desc", limit: "100"
          });
          if (!pr.ok) pr = await supa.sbSelect("community_posts", {
            select: "id,uid,name,code,games,odds,note,bk,likes,reports,created",
            created: "gte." + monthAgo(), reports: "lt.3", order: "created.desc", limit: "100"
          });
          if (pr.ok && Array.isArray(pr.data)) posts = pr.data;
          let cr = await supa.sbSelect("community_comments", {
            select: "id,post_id,uid,name,text,likes,parent,edited,created,reports",
            created: "gte." + monthAgo(), reports: "lt.3", order: "created.asc", limit: "500"
          });
          if (!cr.ok) cr = await supa.sbSelect("community_comments", {
            select: "id,post_id,uid,name,text,created,reports",
            created: "gte." + monthAgo(), reports: "lt.3", order: "created.asc", limit: "500"
          });
          const byPost = {};
          if (cr.ok && Array.isArray(cr.data)) cr.data.forEach(function (c) {
            (byPost[c.post_id] = byPost[c.post_id] || []).push(c);
          });
          posts.forEach(function (p) {
            p.c = byPost[p.id] || [];
            p.odds = Number(p.odds);
            p.likes = Array.isArray(p.likes) ? p.likes : [];
          });
          const ch = await supa.sbSelect("community_chat", {
            select: "id,uid,name,text,created,reports",
            created: "gte." + monthAgo(), reports: "lt.3", order: "created.desc", limit: "100"
          });
          if (ch.ok && Array.isArray(ch.data)) chat = ch.data;
          try {
            const fr = await supa.sbSelect("community_follows", { select: "follower,followee", limit: "5000" });
            if (fr.ok && Array.isArray(fr.data)) follows = fr.data;
          } catch (e2) {}
          try {
            const pr2 = await supa.sbSelect("community_profiles", { select: "uid,bio", limit: "2000" });
            if (pr2.ok && Array.isArray(pr2.data)) profiles = pr2.data;
          } catch (e4) {}
          try { ext = await extRead(); } catch (e5) {}
        } catch (e) {}
      } else {
        try {
          const r = await fetch("https://" + host + "/community.json", { headers: { "Cache-Control": "no-cache" } });
          if (r.ok) { const j = await r.json(); posts = j.posts || []; chat = j.chat || []; }
        } catch (e) {}
        posts = posts.filter(function (p) { return (p.reports || 0) < 3; })
          .sort(function (a, b) { return new Date(b.created) - new Date(a.created); }).slice(0, 100);
        posts.forEach(function (p) { p.c = (p.c || []).filter(function (c) { return (c.reports || 0) < 3; }); });
        chat = chat.filter(function (m) { return (m.reports || 0) < 3; })
          .sort(function (a, b) { return new Date(b.created) - new Date(a.created); }).slice(0, 100);
      }
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ posts: posts, chat: chat, follows: follows, profiles: profiles, ext: ext });
    }

    if (req.method !== "POST") return res.status(405).json({ error: "Use GET or POST" });
    const isAdmin = !!process.env.ADMIN_TOKEN && supa.sameToken(String(req.headers["x-admin-token"] || ""), process.env.ADMIN_TOKEN);
    if (!supa.configured()) return res.status(503).json({ error: "The community board is being upgraded. It will be back shortly." });

    const b = typeof req.body === "object" ? req.body : {};
    const action = String(b.action || "");
    const ip = supa.clientIp(req);

    if (action === "post") {
      const me = await supa.who(b.token, host);
      const dn = await nameFor(me);
      if (!me) return res.status(401).json({ error: "Sign in to post." });
      const kind = String(b.kind || "slip");
      const KINDCAT = { discussion: "discussions", football: "football", basketball: "basketball", analysis: "predictions", reaction: "discussions", news: "discussions", question: "discussions" };
      if (kind !== "slip") {
        if (!KINDCAT[kind]) return res.status(400).json({ error: "Unknown post type." });
        const title = String(b.title || "").replace(/\s+/g, " ").trim().slice(0, 120);
        const body = String(b.body || "").trim().slice(0, 2000);
        if (body.replace(/\s+/g, " ").length < 5) return res.status(400).json({ error: "Write a little more than that." });
        if (BANNED.test(title) || BANNED.test(body)) return res.status(400).json({ error: "Keep it honest: nothing here is guaranteed. Rephrase without the sure-win claim." });
        if (await supa.hitRate("cpost", ip, 10, 3600)) return res.status(429).json({ error: "Too many posts right now. Try again later." });
        const mine = await supa.sbSelect("community_posts", { select: "id", uid: "eq." + me.id, created: "gte." + dayStart(), limit: "10" });
        if (mine.ok && Array.isArray(mine.data) && mine.data.length >= 6) return res.status(429).json({ error: "That is 6 posts today. Come back tomorrow." });
        let mj = null;
        if (b.mj && typeof b.mj === "object" && !Array.isArray(b.mj)) {
          mj = { lg: String(b.mj.lg || "").slice(0, 80), h: String(b.mj.h || "").slice(0, 60), a: String(b.mj.a || "").slice(0, 60), ht: String(b.mj.ht || "").slice(0, 24) };
          if (!mj.h || !mj.a) mj = null;
        }
        const ins = await supa.sbInsert("community_posts", [{
          id: newId(), uid: me.id, name: dn, code: "", games: 0, odds: 0, note: "", bk: "",
          likes: [], reports: 0, created: new Date().toISOString(),
          kind: kind, title: title, body: body, cat: KINDCAT[kind], mj: mj
        }]);
        if (!ins.ok) return res.status(502).json({ error: "This post type needs the database upgrade: run supabase-community-phase2.sql in the Supabase SQL editor, then try again." });
        pruneOld();
        return res.status(200).json({ ok: true });
      }
      const code = String(b.code || "").toUpperCase().replace(/\s+/g, "");
      if (!/^[A-Z0-9]{4,32}$/.test(code)) return res.status(400).json({ error: "Booking codes are 4-32 letters or digits." });
      // The poster never enters games or total odds: the code check below is
      // the only source, reading the exact values off the slip on its bookmaker.
      const note = String(b.note || "").replace(/\s+/g, " ").trim().slice(0, 140);
      const bk = String(b.bookmaker || "").replace(/\s+/g, " ").trim().slice(0, 20);
      const bkey = String(b.bookmaker_key || "").toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 40);
      if (BANNED.test(note) || BANNED.test(code) || (bk && BANNED.test(bk))) return res.status(400).json({ error: "Keep it honest: slips are never guaranteed. Rephrase without the sure-win claim." });
      if (!bk || !bkey) return res.status(400).json({ error: "Choose the bookmaker the code is from, so it can be verified." });
      if (await supa.hitRate("cpost", ip, 10, 3600)) return res.status(429).json({ error: "Too many posts right now. Try again later." });
      const mine = await supa.sbSelect("community_posts", { select: "id", uid: "eq." + me.id, created: "gte." + dayStart(), limit: "4" });
      if (mine.ok && Array.isArray(mine.data) && mine.data.length >= 3) return res.status(429).json({ error: "You have posted 3 slips today. Come back tomorrow." });
      const vr = await verifyCode(code, bkey);
      if (!vr.ok) return res.status(400).json({ error: vr.message });
      // The code itself is already verified above; if its games or total odds
      // could not be parsed on the bookmaker, the post still goes out and the
      // card simply shows what was read.
      const games2 = vr.games || 0;
      const odds2 = vr.odds || 0;
      const row = {
        id: newId(), uid: me.id, name: dn, code: code,
        games: games2, odds: odds2,
        note: note, bk: bk, likes: [], reports: 0, created: new Date().toISOString(),
        ver: !vr.skipped
      };
      let ins = await supa.sbInsert("community_posts", [row]);
      if (!ins.ok) { delete row.ver; ins = await supa.sbInsert("community_posts", [row]); }
      if (!ins.ok) return res.status(502).json({ error: "Could not save the slip. Try again shortly." });
      pruneOld();
      return res.status(200).json({ ok: true });
    }

    if (action === "comment") {
      const me = await supa.who(b.token, host);
      const dn = await nameFor(me);
      if (!me) return res.status(401).json({ error: "Sign in to comment." });
      const id = String(b.id || "").replace(/[^a-zA-Z0-9]/g, "");
      const text = String(b.text || "").replace(/\s+/g, " ").trim().slice(0, 280);
      if (!id) return res.status(400).json({ error: "id required" });
      if (!text) return res.status(400).json({ error: "Write something first." });
      if (BANNED.test(text)) return res.status(400).json({ error: "Keep it honest: nothing here is guaranteed. Rephrase without the sure-win claim." });
      if (await supa.hitRate("ccomment", ip, 20, 3600)) return res.status(429).json({ error: "Too many comments right now. Try again later." });
      const mine = await supa.sbSelect("community_comments", { select: "id", uid: "eq." + me.id, created: "gte." + dayStart(), limit: "31" });
      if (mine.ok && Array.isArray(mine.data) && mine.data.length >= 30) return res.status(429).json({ error: "That is 30 comments today. Come back tomorrow." });
      const ex = await supa.sbSelect("community_posts", { select: "id", id: "eq." + id, limit: "1" });
      if (!ex.ok || !Array.isArray(ex.data) || !ex.data[0]) return res.status(404).json({ error: "Slip not found." });
      const parent = String(b.parent || "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 40);
      const row = { id: newId(), post_id: id, uid: me.id, name: dn, text: text, created: new Date().toISOString(), reports: 0 };
      if (parent) { row.parent = parent; row.edited = false; row.likes = []; }
      const ins = await supa.sbInsert("community_comments", [row]);
      if (!ins.ok) return res.status(502).json({ error: parent ? "Replying needs the database upgrade: run supabase-community-phase2.sql in Supabase." : "Could not save the comment. Try again shortly." });
      try {
        const own = await supa.sbSelect("community_posts", { select: "uid", id: "eq." + id, limit: "1" });
        if (own.ok && Array.isArray(own.data) && own.data[0] && String(own.data[0].uid) !== String(me.id)) {
          await supa.sbInsert("community_notifs", [{ id: newId(), uid: String(own.data[0].uid), type: "comment", actor: dn, ref: id, created: new Date().toISOString(), read: false }]);
        }
      } catch (e3) {}
      return res.status(200).json({ ok: true });
    }

    if (action === "chat") {
      const me = await supa.who(b.token, host);
      const dn = await nameFor(me);
      if (!me) return res.status(401).json({ error: "Sign in to join the room." });
      const text = String(b.text || "").replace(/\s+/g, " ").trim().slice(0, 280);
      if (!text) return res.status(400).json({ error: "Write something first." });
      if (BANNED.test(text)) return res.status(400).json({ error: "Keep it honest: nothing here is guaranteed. Rephrase without the sure-win claim." });
      if (await supa.hitRate("cchat", ip, 20, 3600)) return res.status(429).json({ error: "Too many messages right now. Try again later." });
      const mine = await supa.sbSelect("community_chat", { select: "id", uid: "eq." + me.id, created: "gte." + dayStart(), limit: "31" });
      if (mine.ok && Array.isArray(mine.data) && mine.data.length >= 30) return res.status(429).json({ error: "That is 30 messages today. Come back tomorrow." });
      const ins = await supa.sbInsert("community_chat", [{ id: newId(), uid: me.id, name: dn, text: text, created: new Date().toISOString(), reports: 0 }]);
      if (!ins.ok) return res.status(502).json({ error: "Could not save the message. Try again shortly." });
      return res.status(200).json({ ok: true });
    }

    if (action === "like") {
      const me = await supa.who(b.token, host);
      const dn = await nameFor(me);
      if (!me) return res.status(401).json({ error: "Sign in to like a slip." });
      const id = String(b.id || "").replace(/[^a-zA-Z0-9]/g, "");
      if (!id) return res.status(400).json({ error: "id required" });
      if (await supa.hitRate("clike", ip, 60, 3600)) return res.status(429).json({ error: "Too many actions right now. Try again later." });
      const g = await supa.sbSelect("community_posts", { select: "uid,likes", id: "eq." + id, limit: "1" });
      const row = g.ok && Array.isArray(g.data) && g.data[0];
      if (!row) return res.status(404).json({ error: "Slip not found." });
      const likes = Array.isArray(row.likes) ? row.likes : [];
      const i = likes.indexOf(me.id);
      if (i >= 0) likes.splice(i, 1);
      else {
        if (likes.length >= 500) return res.status(429).json({ error: "Too many likes on this slip." });
        likes.push(me.id);
      }
      const u = await supa.sbUpdate("community_posts", { id: "eq." + id }, { likes: likes });
      if (u.ok && i < 0 && row.uid && String(row.uid) !== String(me.id)) {
        try { await supa.sbInsert("community_notifs", [{ id: newId(), uid: String(row.uid), type: "like", actor: dn, ref: id, created: new Date().toISOString(), read: false }]); } catch (e5) {}
      }
      if (!u.ok) return res.status(502).json({ error: "Could not save that. Try again shortly." });
      return res.status(200).json({ ok: true });
    }

    if (action === "report") {
      const me = await supa.who(b.token, host);
      if (!me) return res.status(401).json({ error: "Sign in to report a slip." });
      const id = String(b.id || "").replace(/[^a-zA-Z0-9]/g, "");
      if (!id) return res.status(400).json({ error: "id required" });
      if (await supa.hitRate("creport", ip, 60, 3600)) return res.status(429).json({ error: "Too many reports right now. Try again later." });
      const r = await supa.sbRpc("report_bump", { p_table: "post", p_id: id });
      if (!r.ok) return res.status(502).json({ error: "Could not save the report. Try again shortly." });
      return res.status(200).json({ ok: true });
    }

    if (action === "reportm" || action === "reportc") {
      const me = await supa.who(b.token, host);
      if (!me) return res.status(401).json({ error: "Sign in to report." });
      if (await supa.hitRate("creport", ip, 60, 3600)) return res.status(429).json({ error: "Too many reports right now. Try again later." });
      if (action === "reportm") {
        const mid = String(b.mid || "").replace(/[^a-zA-Z0-9]/g, "");
        const r = await supa.sbRpc("report_bump", { p_table: "chat", p_id: mid });
        if (!r.ok) return res.status(404).json({ error: "Message not found." });
        return res.status(200).json({ ok: true });
      }
      const id = String(b.id || "").replace(/[^a-zA-Z0-9]/g, "");
      const cid = String(b.cid || "").replace(/[^a-zA-Z0-9]/g, "");
      const r = await supa.sbRpc("report_bump", { p_table: "comment", p_id: cid });
      if (!r.ok) return res.status(404).json({ error: "Comment not found." });
      return res.status(200).json({ ok: true });
    }

    // delete needs either the poster's own session or the admin token
    if (action === "notifs") {
      const me = await supa.who(b.token, host);
      if (!me) return res.status(401).json({ error: "Sign in first." });
      const g = await supa.sbSelect("community_notifs", { select: "*", uid: "eq." + String(me.id), limit: "50" });
      const rows = g.ok && Array.isArray(g.data) ? g.data : [];
      rows.sort((x, y) => String(y.created).localeCompare(String(x.created)));
      return res.status(200).json({ ok: true, notifs: rows });
    }

    if (action === "clearnotifs") {
      const me = await supa.who(b.token, host);
      if (!me) return res.status(401).json({ error: "Sign in first." });
      await supa.sbDelete("community_notifs", { uid: "eq." + String(me.id) });
      return res.status(200).json({ ok: true });
    }

    if (action === "modqueue") {
      const atok = String(req.headers["x-admin-token"] || "");
      if (!process.env.ADMIN_TOKEN || atok !== process.env.ADMIN_TOKEN) return res.status(403).json({ error: "Admin only." });
      const g = await supa.sbSelect("community_posts", { select: "id,uid,name,kind,title,body,cat,reports,created", reports: "gte.1", limit: "50" });
      const rows = g.ok && Array.isArray(g.data) ? g.data : [];
      return res.status(200).json({ ok: true, reported: rows });
    }

    if (action === "delete" || action === "delcomment" || action === "delchat") {
      const me = isAdmin ? null : await supa.who(b.token, host);
      if (!isAdmin && !me) return res.status(401).json({ error: "Sign in first." });
      if (action === "delete") {
        const id = String(b.id || "").replace(/[^a-zA-Z0-9]/g, "");
        if (!id) return res.status(400).json({ error: "id required" });
        const g = await supa.sbSelect("community_posts", { select: "uid", id: "eq." + id, limit: "1" });
        const row = g.ok && Array.isArray(g.data) && g.data[0];
        if (!row) return res.status(404).json({ error: "Slip not found." });
        if (!isAdmin && String(row.uid) !== me.id) return res.status(403).json({ error: "You can only delete your own slips." });
        await supa.sbDelete("community_posts", { id: "eq." + id });
        await supa.sbDelete("community_comments", { post_id: "eq." + id });
        return res.status(200).json({ ok: true });
      }
      if (action === "delchat") {
        const mid = String(b.mid || "").replace(/[^a-zA-Z0-9]/g, "");
        const g = await supa.sbSelect("community_chat", { select: "uid", id: "eq." + mid, limit: "1" });
        const row = g.ok && Array.isArray(g.data) && g.data[0];
        if (!row) return res.status(404).json({ error: "Message not found." });
        if (!isAdmin && String(row.uid) !== me.id) return res.status(403).json({ error: "You can only delete your own messages." });
        await supa.sbDelete("community_chat", { id: "eq." + mid });
        return res.status(200).json({ ok: true });
      }
      const id = String(b.id || "").replace(/[^a-zA-Z0-9]/g, "");
      const cid = String(b.cid || "").replace(/[^a-zA-Z0-9]/g, "");
      const g = await supa.sbSelect("community_comments", { select: "uid", id: "eq." + cid, post_id: "eq." + id, limit: "1" });
      const row = g.ok && Array.isArray(g.data) && g.data[0];
      if (!row) return res.status(404).json({ error: "Comment not found." });
      if (!isAdmin && String(row.uid) !== me.id) return res.status(403).json({ error: "You can only delete your own comments." });
      await supa.sbDelete("community_comments", { id: "eq." + cid });
      return res.status(200).json({ ok: true });
    }

    if (action === "clike") {
      const me = await supa.who(b.token, host);
      const dn = await nameFor(me);
      if (!me) return res.status(401).json({ error: "Sign in to like." });
      const cid = String(b.cid || "").replace(/[^a-zA-Z0-9]/g, "");
      if (!cid) return res.status(400).json({ error: "cid required" });
      const g = await supa.sbSelect("community_comments", { select: "uid,likes", id: "eq." + cid, limit: "1" });
      if (!g.ok || !Array.isArray(g.data) || !g.data[0]) return res.status(404).json({ error: "Comment not found." });
      const likes = Array.isArray(g.data[0].likes) ? g.data[0].likes : [];
      const i = likes.indexOf(me.id);
      if (i >= 0) likes.splice(i, 1); else likes.push(me.id);
      const u = await supa.sbUpdate("community_comments", { id: "eq." + cid }, { likes: likes });
      if (u.ok && i < 0 && g.data[0].uid && String(g.data[0].uid) !== String(me.id)) {
        try { await supa.sbInsert("community_notifs", [{ id: newId(), uid: String(g.data[0].uid), type: "clike", actor: dn, ref: cid, created: new Date().toISOString(), read: false }]); } catch (e5) {}
      }
      if (!u.ok) return res.status(502).json({ error: "Liking comments needs the database upgrade: run supabase-community-phase2.sql in Supabase." });
      return res.status(200).json({ ok: true, liked: i < 0 });
    }

    if (action === "editcomment") {
      const me = await supa.who(b.token, host);
      if (!me) return res.status(401).json({ error: "Sign in first." });
      const cid = String(b.cid || "").replace(/[^a-zA-Z0-9]/g, "");
      const text = String(b.text || "").replace(/\s+/g, " ").trim().slice(0, 280);
      if (!cid || !text) return res.status(400).json({ error: "Write something first." });
      if (BANNED.test(text)) return res.status(400).json({ error: "Keep it honest: nothing here is guaranteed." });
      const g = await supa.sbSelect("community_comments", { select: "uid", id: "eq." + cid, limit: "1" });
      const row = g.ok && Array.isArray(g.data) && g.data[0];
      if (!row) return res.status(404).json({ error: "Comment not found." });
      if (String(row.uid) !== String(me.id)) return res.status(403).json({ error: "You can only edit your own comments." });
      const u = await supa.sbUpdate("community_comments", { id: "eq." + cid }, { text: text, edited: true });
      if (!u.ok) return res.status(502).json({ error: "Editing needs the database upgrade: run supabase-community-phase2.sql in Supabase." });
      return res.status(200).json({ ok: true });
    }

    if (action === "follow" || action === "unfollow") {
      const me = await supa.who(b.token, host);
      const dn = await nameFor(me);
      if (!me) return res.status(401).json({ error: "Sign in first." });
      const f = String(b.followee || "").replace(/[^a-zA-Z0-9-]/g, "");
      if (!f || f === String(me.id)) return res.status(400).json({ error: "Pick someone else to follow." });
      if (action === "follow") {
        const ins = await supa.sbInsert("community_follows", [{ follower: String(me.id), followee: f }], true);
        if (ins.ok) { try { await supa.sbInsert("community_notifs", [{ id: newId(), uid: f, type: "follow", actor: dn, ref: String(me.id), created: new Date().toISOString(), read: false }]); } catch (e6) {} }
        if (!ins.ok) return res.status(502).json({ error: "Following needs the database upgrade: run supabase-community-phase2.sql in Supabase." });
      } else {
        await supa.sbDelete("community_follows", { follower: "eq." + String(me.id), followee: "eq." + f });
      }
      return res.status(200).json({ ok: true });
    }

    if (action === "profile") {
      const me = await supa.who(b.token, host);
      if (!me) return res.status(401).json({ error: "Sign in first." });
      if (b.bio !== undefined) {
        const bio = String(b.bio || "").replace(/\s+/g, " ").trim().slice(0, 200);
        const up = await supa.sbInsert("community_profiles", [{ uid: String(me.id), bio: bio }], true);
        if (!up.ok) return res.status(502).json({ error: "Profiles need the database upgrade: run supabase-community-phase2.sql in Supabase." });
      }
      if (b.name !== undefined) {
        const nm = cleanName(b.name);
        if (!nm) return res.status(400).json({ error: "Names are 2-30 characters." });
        const ext = await extRead();
        const mine = ext[String(me.id)] || null;
        const key = nm.toLowerCase();
        const same = !!(mine && mine.n && String(mine.n).toLowerCase() === key);
        if (!same) {
          if (/fixturio/i.test(nm)) return res.status(409).json({ error: "That name is reserved. Pick a different one." });
          for (const uid2 in ext) {
            if (String(uid2) === String(me.id)) continue;
            const o = ext[uid2];
            if (o && o.n && String(o.n).toLowerCase() === key) {
              return res.status(409).json({ error: "That name is already taken by another member. Pick a different one." });
            }
          }
          // One name change per member, then a 30-day wait before the next.
          if (mine && mine.t) {
            const last = new Date(mine.t).getTime();
            const WAIT = 30 * 24 * 60 * 60 * 1000;
            if (isFinite(last) && Date.now() - last < WAIT) {
              const next = new Date(last + WAIT).toISOString().slice(0, 10);
              return res.status(429).json({ error: "You changed your name recently. You can change it again after " + next + "." });
            }
          }
        }
        if (!same) {
          ext[String(me.id)] = Object.assign({}, mine || {}, { n: nm, t: new Date().toISOString() });
          await extWrite(ext);
        }
      }
      return res.status(200).json({ ok: true });
    }

    if (action === "avatar") {
      const me = await supa.who(b.token, host);
      if (!me) return res.status(401).json({ error: "Sign in first." });
      const d = String(b.data || "");
      const m = /^data:image\/(jpeg|png);base64,([A-Za-z0-9+\/=]+)$/.exec(d);
      if (!m) return res.status(400).json({ error: "Send the photo as a JPG or PNG image." });
      let buf = null;
      try { buf = Buffer.from(m[2], "base64"); } catch (e0) { buf = null; }
      if (!buf || buf.length < 100 || buf.length > 250 * 1024) return res.status(400).json({ error: "That photo is too large. Try a smaller one." });
      const isPng = m[1] === "png";
      const magicOk = isPng ? (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) : (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff);
      if (!magicOk) return res.status(400).json({ error: "That file is not a real photo. Try another image." });
      const base = supa.url();
      const key = String(me.id) + "/avatar." + (isPng ? "png" : "jpg");
      const upHdrs = { apikey: supa.serviceKey(), Authorization: "Bearer " + supa.serviceKey(), "Content-Type": isPng ? "image/png" : "image/jpeg", "x-upsert": "true" };
      let up = await fetch(base + "/storage/v1/object/avatars/" + key, { method: "POST", headers: upHdrs, body: buf });
      if (!up.ok) {
        // First ever photo: the avatars bucket may not exist yet. Create it
        // (public read) and retry the upload once.
        const cb = await fetch(base + "/storage/v1/bucket", { method: "POST", headers: { apikey: supa.serviceKey(), Authorization: "Bearer " + supa.serviceKey(), "Content-Type": "application/json" }, body: JSON.stringify({ name: "avatars", public: true }) });
        if (cb.ok || cb.status === 409) up = await fetch(base + "/storage/v1/object/avatars/" + key, { method: "POST", headers: upHdrs, body: buf });
      }
      if (!up.ok) return res.status(502).json({ error: "Could not save the photo right now. Try again shortly." });
      const pub = base + "/storage/v1/object/public/avatars/" + key;
      const ext = await extRead();
      ext[String(me.id)] = Object.assign({}, ext[String(me.id)] || {}, { a: pub, t: new Date().toISOString() });
      await extWrite(ext);
      return res.status(200).json({ ok: true, avatar: pub });
    }

    return res.status(400).json({ error: "Unknown action." });
  } catch (e) {
    return res.status(502).json({ error: "The community service is having trouble. Try again shortly." });
  }
};
