// On-demand predictions for the screenshot-to-slip flow. A visitor's upload
// can name games that are not on today's prediction slate (tomorrow, the day
// after, or an unslated match today). For those, this endpoint computes a
// qualified prediction from each team's last ten games with home/away splits
// and recent-form weighting, blended with the fixture's bookmaker odds, then
// caches everything so later requests cost nothing. Real data only: a team
// with no recent games gets no prediction, never an invented one.
const supa = require("../lib/supa");

const API = "https://v3.football.api-sports.io";
const CACHE_TTL_MS = 48 * 3600000;      // a cached prediction serves for 2 days
const TEAM_TTL_MS = 24 * 3600000;       // team form refreshes daily at most
const DAILY_CAP = 20;                    // uncached computations per UTC day, global
const PER_REQUEST_CAP = 12;              // uncached computations per request
const QUOTA_FLOOR = 8;                   // stop when the football API has this few calls left today
const MAX_KEEP = 400;                    // cache entries kept in the settings row
const MIN_GAMES = 3;                     // below this, no qualified prediction

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST only" });
  // Vercel hands JSON requests over as a parsed object on some runtimes and
  // as a raw string on others; accept both.
  let body = null;
  if (req.body && typeof req.body === "object") body = req.body;
  else { try { body = JSON.parse(req.body || "{}"); } catch (e) { body = null; } }
  const list = body && Array.isArray(body.matches) ? body.matches.slice(0, 15) : [];
  if (!list.length) return res.status(200).json({ ok: true, results: [], note: "no matches sent" });

  if (!process.env.API_FOOTBALL_KEY) return res.status(200).json({ ok: true, results: list.map(m => ({ id: m.id, ok: false, reason: "Predictions are resting right now." })) });

  const ip = supa.clientIp(req);
  if (await supa.hitRate("scanpred", ip, 10, 86400)) {
    return res.status(200).json({ ok: true, results: list.map(m => ({ id: m.id, ok: false, reason: "Daily limit reached for fresh predictions. Saved ones still load." })) });
  }

  // Cache and quota live in the settings row. Read, merge, write back.
  let cfg = null, cache = {}, teams = {}, quota = null;
  try {
    const r = await supa.sbSelect("admin_settings", { select: "config", id: "eq.1", limit: "1" });
    cfg = r.ok && Array.isArray(r.data) && r.data[0] ? (r.data[0].config || {}) : null;
  } catch (e) {}
  if (cfg && cfg.scan_predictions && typeof cfg.scan_predictions === "object") cache = cfg.scan_predictions;
  if (cfg && cfg.scan_teams && typeof cfg.scan_teams === "object") teams = cfg.scan_teams;
  const today = new Date().toISOString().slice(0, 10);
  if (cfg && cfg.scan_q && cfg.scan_q.d === today) quota = cfg.scan_q; else quota = { d: today, used: 0 };

  const now = Date.now();
  const out = [], need = [];
  for (const m of list) {
    if (!m || typeof m.id !== "number" || typeof m.hid !== "number" || typeof m.aid !== "number") continue;
    const c = cache[m.id];
    if (c && now - new Date(c.t).getTime() < CACHE_TTL_MS && c.ko === (m.ko || c.ko)) {
      out.push({ id: m.id, ok: true, markets: c.mk, why: c.why, n: c.n, src: "quick", cached: true });
    } else need.push(m);
  }

  let usedHere = 0, quotaLeft = Math.max(0, DAILY_CAP - quota.used);
  let die = false, dirtyTeams = false;
  for (const m of need) {
    if (usedHere >= PER_REQUEST_CAP || quotaLeft <= 0 || die) {
      out.push({ id: m.id, ok: false, reason: usedHere >= PER_REQUEST_CAP ? "Too many fresh games in one screenshot. Split the screenshot or try the top ones first." : "Fresh predictions are resting for today. Saved ones still load." });
      continue;
    }
    const p = await predict(m, teams, () => { dirtyTeams = true; });
    usedHere++; quotaLeft--;
    if (p.stop) die = true;
    if (p.ok) {
      out.push({ id: m.id, ok: true, markets: p.markets, why: p.why, n: p.n, src: "quick", cached: false });
      cache[m.id] = { t: new Date().toISOString(), ko: m.ko || "", mk: p.markets, why: p.why, n: p.n };
    } else {
      out.push({ id: m.id, ok: false, reason: p.reason });
    }
    if (p.remaining != null && p.remaining < QUOTA_FLOOR) die = true;
  }

  if ((usedHere > 0 || dirtyTeams) && cfg) {
    if (usedHere > 0) cfg.scan_q = { d: today, used: quota.used + usedHere };
    cfg.scan_predictions = prune(cache, MAX_KEEP);
    cfg.scan_teams = prune(teams, 600);
    try { await supa.sbRpc("save_admin_settings", { p_config: cfg }); } catch (e) {}
  }
  return res.status(200).json({ ok: true, results: out });
};

function prune(cache, keep) {
  const ids = Object.keys(cache);
  if (ids.length <= keep) return cache;
  ids.sort((a, b) => new Date(cache[b].t) - new Date(cache[a].t));
  const next = {};
  ids.slice(0, keep).forEach(k => next[k] = cache[k]);
  return next;
}

async function api(path) {
  const r = await fetch(API + path, { headers: { "x-apisports-key": process.env.API_FOOTBALL_KEY } });
  const d = await r.json();
  return { d, remaining: parseInt(r.headers.get("x-ratelimit-requests-remaining"), 10) };
}

// Team form from the last ten games: weighted per-game scoring and conceding,
// overall and split by venue (a team's home numbers only from its home games).
// Recency-weighted (each game back counts 0.9 as much as the one before), and
// every rate shrinks toward the overall rate, then toward the league-wide
// prior, so a tiny sample cannot produce an extreme estimate.
const PRIOR_GF = 1.35, PRIOR_GA = 1.25;
function shrink(x, k, prior) {
  if (k <= 0) return prior;
  const w = k / (k + 3);
  return w * x + (1 - w) * prior;
}
async function predict(m, teams, markTeamsDirty) {
  const out = { ok: false };
  const home = await teamForm(m.hid, teams, markTeamsDirty);
  out.remaining = home.remaining;
  if (home.err) { out.reason = "Form lookup unavailable right now."; out.dbg = home.err; return out; }
  if (home.n < MIN_GAMES) { out.reason = "Not enough recent games for a qualified prediction."; return out; }
  const away = await teamForm(m.aid, teams, markTeamsDirty);
  out.remaining = away.remaining != null ? Math.min(out.remaining == null ? 99 : out.remaining, away.remaining) : out.remaining;
  if (away.err) { out.reason = "Form lookup unavailable right now."; out.dbg = away.err; return out; }
  if (away.n < MIN_GAMES) { out.reason = "Not enough recent games for a qualified prediction."; return out; }

  // Venue-aware rates, each shrunk: the team's venue rate first toward its
  // own overall rate, then the blended rate toward the global prior.
  function rate(side, venue) {
    const v = venue === "home" ? side.hgf : side.agf;
    const vk = venue === "home" ? side.hk : side.ak;
    const ov = side.gf, k = side.n;
    return shrink(shrink(v, vk, ov), k, venue === "home" ? PRIOR_GF : PRIOR_GA);
  }
  function drate(side, venue) {
    const v = venue === "home" ? side.hga : side.aga;
    const vk = venue === "home" ? side.hk : side.ak;
    const ov = side.ga, k = side.n;
    return shrink(shrink(v, vk, ov), k, venue === "home" ? PRIOR_GA : PRIOR_GA);
  }
  const atkH = rate(home, "home"), defA = drate(away, "away");
  const atkA = rate(away, "away"), defH = drate(home, "home");
  const xh = Math.max(0.25, Math.min(3.5, (atkH + defA) / 2));
  const xa = Math.max(0.25, Math.min(3.5, (atkA + defH) / 2));
  const P = poisson(xh, xa);
  let mk = [
    { market: "Home win", prob: round2(P.h) }, { market: "Draw", prob: round2(P.d) }, { market: "Away win", prob: round2(P.a) },
    { market: "Double chance 1X", prob: round2(P.h + P.d) }, { market: "Double chance X2", prob: round2(P.d + P.a) }, { market: "Double chance 12", prob: round2(P.h + P.a) },
    { market: "Over 2.5 goals", prob: round2(P.o25) }, { market: "Under 2.5 goals", prob: round2(1 - P.o25) },
    { market: "Both teams to score", prob: round2(P.btts) }, { market: "Both teams not to score", prob: round2(1 - P.btts) }
  ];
  const odds = await matchWinner(m.id);
  if (odds.remaining != null) out.remaining = Math.min(out.remaining == null ? 99 : out.remaining, odds.remaining);
  if (odds.ok) {
    const implied = odds.probs, price = odds.odd;
    mk = mk.map(x => {
      const key = outcomeKey(x.market);
      if (key && implied[key] != null) {
        let p = 0.5 * x.prob + 0.5 * implied[key];
        p = Math.max(implied[key] - 0.12, Math.min(implied[key] + 0.12, p));
        x.prob = round2(p);
        if (price[key] != null) x.odd = price[key];
      }
      return x;
    });
    const s = (mk[0].prob + mk[1].prob + mk[2].prob) || 1;
    mk[0].prob = round2(mk[0].prob / s); mk[1].prob = round2(mk[1].prob / s); mk[2].prob = round2(mk[2].prob / s);
    mk[3].prob = round2(mk[0].prob + mk[1].prob); mk[4].prob = round2(mk[1].prob + mk[2].prob); mk[5].prob = round2(mk[0].prob + mk[2].prob);
  }
  const n = Math.min(home.n, away.n);
  out.ok = true; out.markets = mk; out.n = n;
  out.why = "Form model: " + home.name + " at home score " + atkH.toFixed(1) + ", concede " + defH.toFixed(1) + " per game (last " + home.n + ", recent games weighted); " + away.name + " away score " + atkA.toFixed(1) + ", concede " + defA.toFixed(1) + (odds.ok ? "; blended with current bookmaker odds" : "; no bookmaker odds found, model only") + ". Sample is small, treat as an estimate.";
  return out;
}

async function teamForm(id, teams, markDirty) {
  const c = teams[id];
  if (c && Date.now() - new Date(c.t).getTime() < TEAM_TTL_MS) return Object.assign({ remaining: null, cached: true }, c);
  try {
    const { d, remaining } = await api("/fixtures?team=" + id + "&last=10");
    // The provider answers a blocked or bad query with an errors payload instead
    // of a failure status; record it so the caller can say why, and never treat
    // it as "this team has no recent games".
    const errs = d && d.errors && !Array.isArray(d.errors) && Object.keys(d.errors).length ? JSON.stringify(d.errors).slice(0, 140) : (Array.isArray(d.errors) && d.errors.length ? JSON.stringify(d.errors).slice(0, 140) : null);
    if (errs) return { t: new Date().toISOString(), n: 0, gf: 0, ga: 0, hgf: 0, hga: 0, hk: 0, agf: 0, aga: 0, ak: 0, name: "", remaining: remaining, err: errs };
    const rows = (d && d.response) || [];
    let gf = 0, ga = 0, wsum = 0;
    let hgf = 0, hga = 0, hk = 0, agf = 0, aga = 0, ak = 0;
    for (let i = 0; i < rows.length; i++) {
      const r0 = rows[i];
      if (!r0 || !r0.goals) continue;
      const isHome = r0.teams && r0.teams.home && r0.teams.home.id === id;
      if (!isHome && !(r0.teams && r0.teams.away && r0.teams.away.id === id)) continue;
      const gfn = isHome ? r0.goals.home : r0.goals.away;
      const gan = isHome ? r0.goals.away : r0.goals.home;
      if (gfn == null) continue;
      const w = Math.pow(0.9, i);
      gf += w * gfn; ga += w * gan; wsum += w;
      if (isHome) { hgf += gfn; hga += gan; hk++; } else { agf += gfn; aga += gan; ak++; }
    }
    const f = {
      t: new Date().toISOString(),
      n: wsum ? rows.filter(Boolean).length : 0,
      gf: wsum ? gf / wsum : 0, ga: wsum ? ga / wsum : 0,
      hgf: hk ? hgf / hk : 0, hga: hk ? hga / hk : 0, hk: hk,
      agf: ak ? agf / ak : 0, aga: ak ? aga / ak : 0, ak: ak,
      name: rows.length && rows[0].teams && (rows[0].teams.home && rows[0].teams.home.id === id ? rows[0].teams.home.name : rows[0].teams.away.name) || ""
    };
    if (wsum > 0) { teams[id] = f; markDirty(); }
    return Object.assign({ remaining: remaining, cached: false }, f);
  } catch (e) { return { t: new Date().toISOString(), n: 0, gf: 0, ga: 0, hgf: 0, hga: 0, hk: 0, agf: 0, aga: 0, ak: 0, name: "", remaining: null, err: "fetch failed" }; }
}

async function matchWinner(fid) {
  try {
    const { d, remaining } = await api("/odds?fixture=" + fid);
    const arr = (d && d.response) || [];
    let odd = null;
    for (const b of arr) for (const bet of (b.bookmakers && b.bookmakers[0] && b.bookmakers[0].bets) || []) {
      if (/match winner/i.test(bet.name || "")) {
        for (const v of bet.values || []) {
          const k = /home/i.test(v.value) ? "H" : /away/i.test(v.value) ? "A" : /draw/i.test(v.value) ? "D" : null;
          if (k) { odd = odd || {}; odd[k] = parseFloat(v.odd); }
        }
      }
    }
    if (!odd || odd.H == null || odd.D == null || odd.A == null) return { ok: false, remaining: remaining };
    const inv = { H: 1 / odd.H, D: 1 / odd.D, A: 1 / odd.A };
    const s = inv.H + inv.D + inv.A;
    return { ok: true, probs: { H: inv.H / s, D: inv.D / s, A: inv.A / s }, odd: odd, remaining: remaining };
  } catch (e) { return { ok: false, remaining: null }; }
}

function outcomeKey(market) {
  if (/^home win/i.test(market)) return "H";
  if (/^draw$/i.test(market)) return "D";
  if (/^away win/i.test(market)) return "A";
  return null;
}

function poisson(xh, xa) {
  const ph = pois(xh), pa = pois(xa);
  let h = 0, d = 0, a = 0, o25 = 0, btts = 0;
  for (let i = 0; i <= 8; i++) for (let j = 0; j <= 8; j++) {
    const p = ph[i] * pa[j];
    if (i > j) h += p; else if (i === j) d += p; else a += p;
    if (i + j > 2.5) o25 += p;
    if (i > 0 && j > 0) btts += p;
  }
  const s = h + d + a;
  return { h: h / s, d: d / s, a: a / s, o25: o25 / s, btts: btts / s };
}
function pois(x) {
  const v = [];
  let l = Math.exp(-x);
  for (let k = 0; k <= 8; k++) { v.push(k ? l / k : l); l = l * x; }
  return v;
}
function round2(x) { return Math.round(x * 100) / 100; }
