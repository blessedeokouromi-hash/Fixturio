// Fixturio Bot: the daily 10-leg 1xBet slip builder, Dec 5 2026.
// Called only by the bot workflow (scripts/bot_post.py) via x-bot-key.
// Uses the same bet-code upstream as api/mbc.js (MBC_API_KEY stays in
// Vercel env). resolve costs 0 upstream credits; book costs 2.
const BASE = "https://api.managebetcodes.app/v1";
const crypto = require("crypto");

function key() {
  return (process.env.MBC_API_KEY || "").trim().replace(/^["']+|["']+$/g, "").trim();
}
function headers() {
  return { "X-API-Key": key(), "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() };
}
function botKey() {
  return (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
}
function normTeam(s) {
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}
function teamMatch(a, b) {
  a = normTeam(a); b = normTeam(b);
  if (!a || !b) return false;
  if (a === b) return true;
  const A = a.split(" "), B = b.split(" ");
  const S = A.length <= B.length ? A : B, L = A.length <= B.length ? B : A;
  return S.every(function (t) { return L.indexOf(t) !== -1; });
}
// The picker writes site market names; canonicalize the subset the bot uses.
function canonPick(p) {
  const q = Object.assign({}, p);
  const m = String(q.market || "").trim().toLowerCase();
  const o = String(q.outcome || "").trim();
  if (/^double chance/.test(m)) {
    q.market = "Double Chance";
    const blob = m + " " + o;
    if (/\b(x2|2x)\b/.test(blob)) q.outcome = "2X";
    else if (/\b1x\b/.test(blob)) q.outcome = "1X";
    else if (/\b12\b/.test(blob)) q.outcome = "12";
  }
  return q;
}
// Pin known event ids with one batched events/search (0 credits) so the
// upstream resolve matches exactly instead of loose name matches.
async function preSearch(picks) {
  const day = 86400000;
  const from = new Date(Date.now() - day).toISOString().slice(0, 10);
  const to = new Date(Date.now() + 2 * day).toISOString().slice(0, 10);
  const queries = picks.slice(0, 20).map(function (p) {
    return { q: normTeam(p.home_team) + " vs " + normTeam(p.away_team), from: from, to: to, limit: 6 };
  });
  const r = await fetch(BASE + "/events/search", { method: "POST", headers: headers(), body: JSON.stringify({
    bookmaker: "onexbet", sport: "football", queries: queries,
    include_markets: true, include_unbookable: false, detail: "agent"
  }) });
  const txt = await r.text();
  let j = null;
  try { j = txt ? JSON.parse(txt) : null; } catch (e) {}
  const results = j && Array.isArray(j.results) ? j.results : [];
  if (!results.length) return picks;
  const out = picks.map(function (p) { return Object.assign({}, p); });
  results.forEach(function (res, qi) {
    const p = out[qi];
    if (!p) return;
    const events = Array.isArray(res.events) ? res.events : [];
    const ok = events.filter(function (ev) {
      if (!teamMatch(ev.home, p.home_team) || !teamMatch(ev.away, p.away_team)) return false;
      const ms = Array.isArray(ev.markets) ? ev.markets : [];
      return ms.some(function (m) {
        if (String(m.canonical_market || "").toLowerCase() !== String(p.market || "").toLowerCase()) return false;
        if (p.line != null && m.line && String(p.line) !== String(m.line)) return false;
        return true;
      });
    });
    if (!ok.length) return;
    p.event_id = ok[0].event_id;
    delete p.odds;
  });
  return out;
}

module.exports = async function (req, res) {
  if (req.method !== "POST") { res.status(405).json({ error: "POST only." }); return; }
  if (!key()) { res.status(503).json({ error: "not_configured" }); return; }
  const bk = (req.headers["x-bot-key"] || "").trim();
  if (!botKey() || bk !== botKey()) { res.status(403).json({ error: "forbidden" }); return; }
  const body = req.body || {};
  const a = String(body.action || "");
  try {
    if (a === "resolve") {
      const t0 = Date.now();
      let picks = (Array.isArray(body.picks) ? body.picks : []).slice(0, 20).map(canonPick).filter(function (p) {
        return p.home_team && p.away_team && p.market && p.outcome;
      });
      if (!picks.length) { res.status(400).json({ error: "No picks." }); return; }
      try { picks = await preSearch(picks); } catch (e) {}
      const r = await fetch(BASE + "/resolve", { method: "POST", headers: headers(), body: JSON.stringify({
        bookmaker: "onexbet", picks: picks, strict: true, accept_odds_change: true, detail: "agent"
      }) });
      const text = await r.text();
      let j = null;
      try { j = text ? JSON.parse(text) : null; } catch (e) {}
      if (r.ok && j && Array.isArray(j.picks) && j.summary && (j.summary.market_missing > 0 || j.summary.failed > 0) && Date.now() - t0 < 45000) {
        const retryPicks = picks.map(function (p, i) {
          const q = Object.assign({}, p);
          const fp = j.picks[i] || {};
          if (fp.status === "resolved" && fp.event && fp.event.id) { q.event_id = fp.event.id; delete q.odds; }
          else if (q.event_id) { delete q.event_id; }
          return q;
        });
        const r3 = await fetch(BASE + "/resolve", { method: "POST", headers: headers(), body: JSON.stringify({
          bookmaker: "onexbet", picks: retryPicks, strict: true, accept_odds_change: true, detail: "agent"
        }) });
        const t3 = await r3.text();
        try { const j3 = t3 ? JSON.parse(t3) : null; if (j3 && j3.summary && j3.summary.resolved > (j.summary.resolved || 0)) j = j3; } catch (e) {}
      }
      res.status(r.ok ? 200 : r.status).json(j || { error: "upstream" });
      return;
    }
    if (a === "book") {
      const plan = String(body.plan_id || "");
      if (!/^plan_[a-z0-9]+$/i.test(plan)) { res.status(400).json({ error: "plan_id required." }); return; }
      const r = await fetch(BASE + "/book", { method: "POST", headers: headers(), body: JSON.stringify({
        bookmaker: "onexbet", plan_id: plan, strict: true, accept_odds_change: true
      }) });
      const text = await r.text();
      let j = null;
      try { j = text ? JSON.parse(text) : null; } catch (e) {}
      res.status(r.ok ? 200 : r.status).json(j || { error: "upstream" });
      return;
    }
    res.status(400).json({ error: "Unknown action." });
  } catch (e) {
    res.status(502).json({ error: "upstream_unreachable" });
  }
};
module.exports.maxDuration = 60;
