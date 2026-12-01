// Sends a push notification to every subscriber whenever something new lands
// in the Fixturio community: a room message, a new slip or discussion post,
// or a comment on a slip. Runs every 5 minutes from the community.yml
// workflow (public repo, free Actions minutes); the 5-minute delay is the
// price of staying entirely on the free stack, since the push-signing key
// lives only in GitHub Actions secrets, not in the Vercel functions.
// State (last run's timestamp + recently seen row ids) is kept in
// admin_settings.community_push_state so nothing is sent twice and nothing
// old floods out after a pause. First run after deploy initialises silently.
// Env: VAPID_PRIVATE_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
const PUB =
  "BF0Fz8tRk1iB5Y4eyeXKTdQHwBVygfVq5-O4DHwDjzZdyk2h56yJg_5fgkeYsImEB1ZyjFk6sHcinkZkuSpS35E";
const PRIV = process.env.VAPID_PRIVATE_KEY;
const SB_URL = (process.env.SUPABASE_URL || "https://ncpquoviqczrxupiihvv.supabase.co").replace(/\/$/, "");
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const MAX_PER_TABLE = 6, MAX_TOTAL = 8, STALE_MS = 12 * 60 * 60 * 1000;

const H = { apikey: SB_KEY, Authorization: "Bearer " + SB_KEY, "Content-Type": "application/json" };
async function rest(path, method, body) {
  const r = await fetch(SB_URL + path, { method: method || "GET", headers: H, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  let d = null; try { d = t ? JSON.parse(t) : null; } catch (e) {}
  return { ok: r.ok, status: r.status, data: d };
}
function clip(s, n) { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "\u2026" : s; }

function payloadFor(row, table) {
  if (table === "community_chat") {
    return { title: "New message in the Fixturio room", body: clip(row.name + ": " + row.text, 120), url: "/community.html", tag: "fx-chat-" + row.id };
  }
  if (table === "community_comments") {
    return { title: "New comment on a slip", body: clip(row.name + ": " + row.text, 120), url: "/community.html", tag: "fx-com-" + row.id };
  }
  if (row.kind && row.kind !== "slip") {
    return { title: "New post in the Fixturio community", body: clip(row.name + ": " + (row.title || row.body), 120), url: "/community.html", tag: "fx-post-" + row.id };
  }
  const parts = [row.name + " shared a booking code"];
  if (row.bk) parts[0] += " on " + row.bk;
  if (row.games) parts.push(row.games + (row.games === 1 ? " game" : " games"));
  if (row.odds) parts.push(row.odds + " odds");
  return { title: "New slip posted", body: clip(parts.join(" \u00b7 "), 140), url: "/community.html", tag: "fx-post-" + row.id };
}

async function loadSubs() {
  if (!SB_KEY) throw new Error("SUPABASE_SERVICE_ROLE_KEY missing");
  const g = await rest("/rest/v1/push_subs?select=endpoint,keys&order=added.desc&limit=5000");
  if (!g.ok) throw new Error("Supabase read failed: " + g.status);
  return (g.data || []).map(function (s) { return { endpoint: s.endpoint, keys: s.keys || {} }; });
}
async function dropDead(endpoints) {
  for (const ep of endpoints) {
    try { await rest("/rest/v1/push_subs?endpoint=eq." + encodeURIComponent(ep), "DELETE"); } catch (e) {}
  }
}
async function getState() {
  const g = await rest("/rest/v1/admin_settings?select=config&id=eq.1&limit=1");
  const cfg = (g.ok && g.data && g.data[0] && g.data[0].config) || {};
  return cfg.community_push_state || null;
}
async function saveState(st) {
  const g = await rest("/rest/v1/admin_settings?select=config&id=eq.1&limit=1");
  const cfg = (g.ok && g.data && g.data[0] && g.data[0].config) || {};
  cfg.community_push_state = st;
  const p = await rest("/rest/v1/rpc/save_admin_settings", "POST", { p_config: cfg });
  if (!p.ok) console.log("state save failed:", p.status, JSON.stringify(p.data).slice(0, 200));
}
async function fetchNew(table, since) {
  const qs = "?select=*&created=gt." + encodeURIComponent(since) + "&order=created.asc&limit=" + MAX_PER_TABLE;
  const g = await rest("/rest/v1/" + table + qs);
  if (!g.ok) { console.log(table, "read failed:", g.status); return []; }
  return (g.data || []).filter(function (r) { return r && r.id && !r.reports; });
}

async function main() {
  if (!PRIV) { console.log("VAPID_PRIVATE_KEY missing; community push skipped."); process.exit(0); }
  const webpush = require("web-push");
  webpush.setVapidDetails("mailto:blessed.e.okouromi@gmail.com", PUB, PRIV);
  const subs = await loadSubs();
  let state = await getState();
  if (!state || !state.ts) {
    // First run: initialise to "now" without sending, so a fresh deploy never
    // blasts out the community's whole history.
    const now = new Date().toISOString();
    await saveState({ ts: now, seen: [] });
    console.log("initialised community push state at", now, "subs:", subs.length);
    return;
  }
  const seen = {};
  (state.seen || []).forEach(function (x) { seen[x] = 1; });
  const staleBefore = Date.now() - STALE_MS;
  const jobs = [];
  for (const table of ["community_chat", "community_posts", "community_comments"]) {
    const rows = await fetchNew(table, state.ts);
    for (const r of rows) {
      if (seen[r.id]) continue;
      const t = Date.parse(r.created || "") || 0;
      if (t && t < staleBefore) continue;
      jobs.push({ row: r, table: table, t: t });
      if (jobs.length >= MAX_TOTAL) break;
    }
    if (jobs.length >= MAX_TOTAL) break;
  }
  if (!jobs.length) { console.log("nothing new"); return; }
  console.log("sending", jobs.length, "community notification(s) to", subs.length, "subscriber(s)");
  let sent = 0, failed = 0; const dead = [];
  for (const j of jobs) {
    const payload = JSON.stringify(payloadFor(j.row, j.table));
    await Promise.all(subs.map(async function (s) {
      try { await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload); sent++; }
      catch (e) { const c = e && e.statusCode; if (c === 404 || c === 410) dead.push(s.endpoint); else failed++; }
    }));
  }
  console.log("sent", sent, "failed", failed, "dead", dead.length);
  if (dead.length) { await dropDead(dead); console.log("pruned", dead.length, "dead subscriptions"); }
  const newest = jobs.reduce(function (m, j) { return j.t > m ? j.t : m; }, Date.parse(state.ts) || 0);
  jobs.forEach(function (j) { seen[j.row.id] = 1; });
  const nextSeen = Object.keys(seen).slice(-50);
  await saveState({ ts: new Date(newest + 1).toISOString(), seen: nextSeen });
}
main().catch(function (e) { console.log("community-alerts failed:", e && e.message); process.exit(0); });
