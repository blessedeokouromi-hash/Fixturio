// Bet-code tools proxy (Manage Bet Codes API), Nov 28 2026.
// Powers /betcode.html: convert, convert-to-all, bulk convert, view slip
// (JSON and PNG), merge, split, book (search -> resolve -> book) and
// live tracking.
//
// Upstream: https://api.managebetcodes.app/v1, X-API-Key header.
// The MBC_API_KEY lives only in Vercel environment variables: it is never
// sent to the browser and never appears in this repository.
// Visitor policy: GET /bookmakers is public upstream (no key) and is cached
// 24 h. events/search and resolve cost 0 upstream credits. Every other
// action costs credits, so each visitor gets 3 metered actions a day
// (rate_limits table). MBC pricing Nov 2026: convert 2 cr/target, view 1,
// view image 2, merge 2 + 1 per extra same-bookie code / 2 per foreign,
// split 2 + 1 per extra part, book 2, track start 1. Credits reset daily.
const supa = require("../lib/supa");
const crypto = require("crypto");

const BASE = "https://api.managebetcodes.app/v1";
const DAILY_LIMIT = 3; // metered actions per visitor per day
const WALLET_LIMIT = 100; // signed-in users are wallet-identified and pay per action for convert/book; a much higher ceiling than the anonymous 3
const CACHE_MS = 24 * 3600 * 1000;

let bookieCache = null; // { at, data }
let histCache = null; // { at, data } short-lived history feed

function key() {
  // Strip accidental surrounding quotes/whitespace from the saved value.
  return (process.env.MBC_API_KEY || "").trim().replace(/^["']+|["']+$/g, "").trim();
}

function remainingToday(ip) {
  return supa.sbSelect("rate_limits", { key: "eq.mbc:" + ip, select: "hits,window_start", limit: 1 }).then(function (r) {
    const row = r.ok && Array.isArray(r.data) ? r.data[0] : null;
    if (!row) return DAILY_LIMIT;
    const start = new Date(row.window_start).getTime();
    if (isNaN(start) || Date.now() - start >= 86400 * 1000) return DAILY_LIMIT;
    const left = DAILY_LIMIT - (row.hits || 0);
    return left > 0 ? left : 0;
  }).catch(function () { return DAILY_LIMIT; });
}

// A metered action only costs the visitor when the upstream actually served
// it: a failed lookup (upstream error, quota reply, or our own failure) spent
// no credits, so give the action back instead of punishing retries.
async function refundMeter(kind, id) {
  const key = kind + ":" + id;
  try {
    const r = await supa.sbSelect("rate_limits", { key: "eq." + key, select: "hits,window_start", limit: 1 });
    const row = r.ok && Array.isArray(r.data) ? r.data[0] : null;
    if (!row) return;
    const start = new Date(row.window_start).getTime();
    if (isNaN(start) || Date.now() - start >= 86400 * 1000) return;
    const hits = row.hits || 0;
    if (hits <= 1) await supa.sbDelete("rate_limits", { key: "eq." + key });
    else await supa.sbUpdate("rate_limits", { key: "eq." + key }, { hits: hits - 1 });
  } catch (e) {}
}

function headers() {
  return { "X-API-Key": key(), "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() };
}

function cleanCode(c) { return String(c || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, ""); }

// Stake share links carry the code as sport:NNNNNNN (typed directly, or pasted
// as a whole stake.com URL with iid=sport%3A...). The colon must survive the
// trip upstream, so pull the code out before the alnum-only cleaning.
function stakeCode(raw) {
  const s = String(raw || "");
  if (!/sport/i.test(s) && !/stake\.com/i.test(s)) return null;
  const m = s.match(/stake\.com[\s\S]*?iid=(?:sport%3[Aa]|sport:)(\d{6,12})/i) || s.match(/(?:^|[^a-z])sport\s*:?\s*(\d{6,12})(?:[^0-9]|$)/i);
  return m ? "sport:" + m[1] : null;
}

// Tolerant parse: upstream may wrap lists in data / tracks / results.
function listOf(d, ...names) {
  if (Array.isArray(d)) return d;
  if (d && typeof d === "object") {
    for (const n of names) if (Array.isArray(d[n])) return d[n];
    if (Array.isArray(d.data)) return d.data;
  }
  return [];
}

function normTeam(s) {
  // Fold accented letters first (Công -> Cong) so Vietnamese and other
  // diacritic names match the plain-ASCII names bookmakers list.
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

// Both sides must match: "Sassuolo" matches "Sassuolo Calcio", but
// "Liverpool" does not match 1xBet's novelty "Cody Gakpo" fixtures.
function teamMatch(a, b) {
  a = normTeam(a); b = normTeam(b);
  if (!a || !b) return false;
  if (a === b) return true;
  const A = a.split(" "), B = b.split(" ");
  const S = A.length <= B.length ? A : B, L = A.length <= B.length ? B : A;
  return S.every(function (t) { return L.indexOf(t) !== -1; });
}

// Bookmakers list short forms ("Man Utd", "Spurs", "Wolves") where the
// engine sends full names ("Manchester United"). Used only to pin ambiguous
// resolve candidates; the resolve itself validates the market on the pinned
// event, so a wrong pin fails visibly instead of silently.
const TEAM_ABBR = {
  "utd": "united", "untd": "united",
  "man": "manchester",
  "spurs": "tottenham",
  "wolves": "wolverhampton", "wanderers": "wolverhampton",
  "inter": "internazionale",
  "ath": "athletic"
};
function tokEq(s, l) {
  if (!s || !l) return false;
  if (s === l) return true;
  if (l.indexOf(s) === 0) return true; // "inter" -> internazionale
  return TEAM_ABBR[s] === l;
}
function teamAbbrMatch(a, b) {
  a = normTeam(a); b = normTeam(b);
  if (!a || !b || a === b) return false;
  const A = a.split(" "), B = b.split(" ");
  const S = A.length <= B.length ? A : B, L = A.length <= B.length ? B : A;
  if (S.length === 1) {
    const exp = TEAM_ABBR[S[0]];
    return !!exp && L.indexOf(exp) !== -1; // "Spurs" -> Tottenham Hotspur
  }
  const used = {};
  return S.every(function (t) {
    for (let i = 0; i < L.length; i++) {
      if (!used[i] && tokEq(t, L[i])) { used[i] = 1; return true; }
    }
    return false;
  });
}

async function mbcResolveOnce(payload) {
  const r = await fetch(BASE + "/resolve", { method: "POST", headers: headers(), body: JSON.stringify({
    bookmaker: String(payload.bookmaker || "sportybet").toLowerCase(),
    picks: payload.picks,
    strict: payload.strict !== false,
    accept_odds_change: !!payload.accept_odds_change,
    detail: "agent"
  }) });
  const t = await r.text();
  let j = null;
  try { j = t ? JSON.parse(t) : null; } catch (e) {}
  return r.ok && j && Array.isArray(j.picks) ? j : null;
}

// The service is on v2: every pick needs a selection key (its canonical
// market key, e.g. "football:full:goals:result_3way:any") or the structured
// sport/period/stat/kind fields, plus an outcome. The picker writes our site
// names ("BTTS", "Over/Under", "Second Half Total"); map them before anything
// is sent upstream, typed picks included.
const MBC_KEY = {
  "1x2": "football:full:goals:result_3way:any",
  "double chance": "football:full:goals:double_chance:any",
  "over/under": "football:full:goals:total:any",
  "btts": "football:full:goals:btts:any",
  "both teams to score": "football:full:goals:btts:any",
  "first half total": "football:h1:goals:total:any",
  "second half total": "football:h2:goals:total:any",
  "first half 1x2": "football:h1:goals:result_3way:any",
  "second half 1x2": "football:h2:goals:result_3way:any",
  "first half double chance": "football:h1:goals:double_chance:any",
  "second half double chance": "football:h2:goals:double_chance:any",
  "home total": "football:full:goals:team_total:home",
  "away total": "football:full:goals:team_total:away",
  "draw no bet": "football:full:goals:draw_no_bet:any",
  "first half draw no bet": "football:h1:goals:draw_no_bet:any",
  "second half draw no bet": "football:h2:goals:draw_no_bet:any",
  "home clean sheet": "football:full:goals:clean_sheet:home",
  "away clean sheet": "football:full:goals:clean_sheet:away",
  "european handicap": "football:full:goals:handicap_3way:any",
  "home win to nil": "football:full:goals:win_to_nil:home",
  "away win to nil": "football:full:goals:win_to_nil:away",
  // Corners: resolved exact+bookable on 1xBet and SportyBet (live check Dec 13,
  // over 9.5 @1.70 onexbet / @1.85 sportybet on Arsenal v Bournemouth).
  "corners total": "football:full:corners:total:any",
  "total corners": "football:full:corners:total:any",
  "over/under corners": "football:full:corners:total:any",
  "corners over/under": "football:full:corners:total:any"
};
function canonPick(p) {
  const q = Object.assign({}, p);
  const m = String(q.market || "").trim().toLowerCase();
  const o = String(q.outcome || "").trim();
  // Our site writes totals in sentence form ("Home team over 0.5 goals")
  // and double chance as "X2"; normalize before mapping to keys.
  let mm = m.match(/^(home|away) team (over|under) ([0-9.]+) goals?$/);
  if (mm) { q.market = mm[1] === "home" ? "Home Total" : "Away Total"; q.outcome = mm[2] === "over" ? "Over" : "Under"; q.line = q.line || mm[3]; return canonPick(q); }
  mm = m.match(/^over\/under$/);
  if (mm && /^[0-9.]+$/.test(o) && !("line" in q)) { q.outcome = "Over"; q.line = o; return canonPick(q); }
  // Corners: "Over/Under Corners" with the line in the outcome, and the
  // sentence form "Over 9.5 corners".
  mm = m.match(/^(?:over\/under|total) corners?$/);
  if (mm) {
    q.market = "Corners Total";
    if (/^[0-9.]+$/.test(o) && !("line" in q)) { q.outcome = "Over"; q.line = o; return canonPick(q); }
    return canonPick(q);
  }
  mm = m.match(/^(over|under) ([0-9.]+) corners?$/);
  if (mm) { q.market = "Corners Total"; q.outcome = mm[1]; q.line = q.line || mm[2]; return canonPick(q); }
  if (/^double chance/.test(m)) {
    q.market = "Double Chance";
    const blob = m + " " + o;
    let hit = blob.match(/\b(x2|2x)\b/);
    if (hit) q.outcome = "2X";
    else if (/\b1x\b/.test(blob)) q.outcome = "1X";
    else if (/\b12\b/.test(blob)) q.outcome = "12";
    else if (/home or draw|or home/.test(blob)) q.outcome = "1X";
    else if (/away or draw|draw or away|or away/.test(blob)) q.outcome = "2X";
    else if (/home or away|no draw/.test(blob)) q.outcome = "12";
  }
  else if (m === "btts" || m === "both teams to score") {
    q.market = "BTTS";
    if (/^y/i.test(o)) q.outcome = "Yes";
    else if (/^n/i.test(o)) q.outcome = "No";
  }
  // Selection key + service-cased outcome for the v2 resolve schema.
  const mk = MBC_KEY[String(q.market || "").trim().toLowerCase()];
  if (mk) q.key = mk;
  const oc = String(q.outcome || "").trim();
  if (/^(1X|12|X2|2X)$/i.test(oc)) q.outcome = oc.toUpperCase().replace(/^X2$/, "2X");
  else q.outcome = oc.toLowerCase();
  return q;
}
function canonPicks(list) { return (Array.isArray(list) ? list : []).map(canonPick); }

// Pre-match picks to events with one batched events/search call (0 credits):
// each pick that has exactly one head-to-head event carrying its market gets
// that event_id pinned, with odds dropped (our prices come from a different
// feed than the bookmaker's). Picks that don't match cleanly go to resolve
// unmatched, and autoResolve handles whatever comes back ambiguous.
async function preSearch(body) {
  const picks = Array.isArray(body.picks) ? body.picks : [];
  if (!picks.length) return picks;
  const day = 86400000;
  const from = new Date(Date.now() - day).toISOString().slice(0, 10);
  const to = new Date(Date.now() + 2 * day).toISOString().slice(0, 10);
  const queries = picks.slice(0, 20).map(function (p) {
    return { q: normTeam(p.home_team) + " vs " + normTeam(p.away_team), from: from, to: to, limit: 6 };
  });
  const r = await fetch(BASE + "/events/search", { method: "POST", headers: headers(), body: JSON.stringify({
    bookmaker: String(body.bookmaker || "sportybet").toLowerCase(),
    sport: String(body.sport || "football").toLowerCase(),
    queries: queries,
    include_markets: true,
    include_unbookable: false,
    detail: "agent"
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
      const pk = String(p.key || "").toLowerCase();
      const pm = String(p.market || "").toLowerCase();
      return ms.some(function (m) {
        const mk = String(m.key || m.canonical_market || "").toLowerCase();
        if (pk) { if (mk !== pk) return false; }
        else if (String(m.canonical_market || "").toLowerCase() !== pm) return false;
        if (p.line != null && m.line && String(p.line) !== String(m.line)) return false;
        return true;
      });
    });
    if (!ok.length) return;
    let pick_ev = ok[0];
    if (ok.length > 1 && p.odds != null) {
      let bestd = Infinity;
      ok.forEach(function (ev) {
        const m = (ev.markets || []).filter(function (mm) { return String(mm.canonical_market || "").toLowerCase() === String(p.market || "").toLowerCase(); })[0];
        const oc = m && (m.outcomes || []).filter(function (oo) { return String(oo.canonical_outcome || "").toLowerCase() === String(p.outcome || "").toLowerCase(); })[0];
        const od = oc && parseFloat(oc.odds);
        if (od) {
          const d = Math.abs(od - parseFloat(p.odds));
          if (d < bestd) { bestd = d; pick_ev = ev; }
        }
      });
    }
    p.event_id = pick_ev.event_id;
    delete p.odds;
  });
  // Fallback: per-side search. Some bookmaker names differ from ours
  // (1xBet lists Shanghai SIPG as "Shanghai Port", Cong An Nhan Dan as
  // "Hanoi Police"), so a head-to-head query finds nothing even though
  // the fixture is bookable. Search each team on its own; when exactly
  // one in-window event carries that team, pin it and let resolve
  // validate the market.
  const missing = [];
  out.forEach(function (p, i) { if (!p.event_id) missing.push(i); });
  if (missing.length) {
    const q2 = [];
    missing.forEach(function (i) {
      q2.push({ q: normTeam(out[i].home_team), from: from, to: to, limit: 6 });
      q2.push({ q: normTeam(out[i].away_team), from: from, to: to, limit: 6 });
    });
    try {
      const r2 = await fetch(BASE + "/events/search", { method: "POST", headers: headers(), body: JSON.stringify({
        bookmaker: String(body.bookmaker || "sportybet").toLowerCase(),
        sport: "football",
        queries: q2.slice(0, 40),
        include_markets: true,
        include_unbookable: false,
        detail: "agent"
      }) });
      const t2 = await r2.text();
      let j2 = null;
      try { j2 = t2 ? JSON.parse(t2) : null; } catch (e) {}
      const res2 = j2 && Array.isArray(j2.results) ? j2.results : [];
      res2.forEach(function (res, k) {
        const i = missing[Math.floor(k / 2)];
        if (!out[i] || out[i].event_id) return;
        const side = k % 2; // 0 home side, 1 away side
        const events = Array.isArray(res.events) ? res.events : [];
        const hits = events.filter(function (ev) {
          return side === 0 ? teamMatch(ev.home, out[i].home_team) : teamMatch(ev.away, out[i].away_team);
        });
        if (hits.length === 1) { out[i].event_id = hits[0].event_id; delete out[i].odds; }
        else if (hits.length > 1 && out[i].odds != null) {
          // Several events carry the market: keep the one whose price is
          // closest to the odds the pick came with.
          let bestd = Infinity, best = hits[0];
          hits.forEach(function (ev) {
            const mkt = (ev.markets || []).filter(function (mm) { return String(mm.canonical_market || "").toLowerCase() === String(out[i].market || "").toLowerCase(); })[0];
            const oc = mkt && (mkt.outcomes || []).filter(function (oo) { return String(oo.canonical_outcome || "").toLowerCase() === String(out[i].outcome || "").toLowerCase(); })[0];
            const od = oc && parseFloat(oc.odds);
            if (od) { const d = Math.abs(od - parseFloat(out[i].odds)); if (d < bestd) { bestd = d; best = ev; } }
          });
          out[i].event_id = best.event_id; delete out[i].odds;
        }
      });
    } catch (e) { /* fallback is best-effort */ }
  }
  return out;
}

// MBC's event index holds duplicate entries for the same fixture (same teams,
// league and kickoff, but one copy carries markets and the other is empty),
// so a plain resolve returns "ambiguous" even for an exact match. Retry each
// ambiguous pick with its candidate event_ids (resolve costs 0 credits),
// pinning the first candidate that resolves, then return one final plan with
// the winners pinned. Odds are dropped on retried picks: our prices come from
// a different feed than the bookmaker, so keeping them would flip the pick to
// odds_changed even when the right event was found.
async function autoResolve(body, first, base) {
  const orig = Array.isArray(base) && base.length ? base : (Array.isArray(body.picks) ? body.picks : []);
  const cands = {}; // pick index -> candidate event_ids that match both teams
  first.picks.forEach(function (p) {
    if (p.status !== "ambiguous") return;
    const req = orig[p.index] || {};
    const ok = (p.candidates || []).filter(function (c) {
      const okH = teamMatch(c.home, req.home_team) || teamAbbrMatch(c.home, req.home_team);
      const okA = teamMatch(c.away, req.away_team) || teamAbbrMatch(c.away, req.away_team);
      return okH && okA;
    }).map(function (c) { return c.event_id; }).slice(0, 3);
    if (ok.length) cands[p.index] = ok;
  });
  const idxs = Object.keys(cands);
  if (!idxs.length) return first;
  const rounds = Math.max.apply(null, idxs.map(function (i) { return cands[i].length; }));
  const pinned = {}; // pick index -> winning event_id
  let last = first;
  for (let round = 0; round < rounds; round++) {
    const picks = orig.map(function (p, i) {
      const q = Object.assign({}, p);
      if (pinned[i]) { q.event_id = pinned[i]; delete q.odds; }
      else if (cands[i] && cands[i][round]) { q.event_id = cands[i][round]; delete q.odds; }
      return q;
    });
    const rr = await mbcResolveOnce(Object.assign({}, body, { picks: picks }));
    if (!rr) break;
    last = rr;
    rr.picks.forEach(function (p) {
      const i = p.index;
      if (cands[i] && !pinned[i] && p.status === "resolved" && p.event && p.event.id) pinned[i] = p.event.id;
    });
    if (idxs.every(function (i) { return pinned[i]; })) break;
  }
  const picks = orig.map(function (p, i) {
    const q = Object.assign({}, p);
    if (pinned[i]) { q.event_id = pinned[i]; delete q.odds; }
    return q;
  });
  const fin = await mbcResolveOnce(Object.assign({}, body, { picks: picks }));
  return fin || last;
}

module.exports = async (req, res) => {
  const ip = supa.clientIp(req);

  if (req.method === "GET") {
    const want = String(req.query.action || "bookies");

    if (want === "quota") {
      res.status(200).json({ left: await remainingToday(ip), limit: DAILY_LIMIT, configured: !!key() });
      return;
    }

    if (want !== "bookies") { res.status(400).json({ error: "Unknown action." }); return; }

    // Public upstream, no key, cached 24 h so the page never costs credits.
    try {
      if (bookieCache && Date.now() - bookieCache.at < CACHE_MS) {
        res.status(200).json({ bookies: bookieCache.data, left: await remainingToday(ip), limit: DAILY_LIMIT, configured: !!key() });
        return;
      }
      const r = await fetch(BASE + "/bookmakers");
      const text = await r.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch (e) {}
      const raw = listOf(data, "bookmakers");
      const list = raw.map(function (b) {
        return {
          key: String(b.key || b.id || "").trim(),
          name: String(b.name || b.key || "").trim(),
          book: b.book === true || b.book === undefined ? true : !!b.book,
          search: !!b.search,
          track: !!b.track
        };
      }).filter(function (b) { return b.key; });
      if (!list.length) throw new Error("bookies unavailable");
      bookieCache = { at: Date.now(), data: list };
      res.status(200).json({ bookies: list, left: await remainingToday(ip), limit: DAILY_LIMIT, configured: !!key() });
    } catch (e) {
      res.status(502).json({ error: "Could not load the bookmaker list. Try again in a moment." });
    }
    return;
  }

  if (req.method !== "POST") { res.status(405).json({ error: "Method not allowed." }); return; }

  let body = {};
  try { body = typeof req.body === "object" && req.body ? req.body : JSON.parse(req.body || "{}"); } catch (e) {}
  const a = String(body.action || "").trim();
  if (!a) { res.status(400).json({ error: "Missing action." }); return; }

  const bk = cleanCode(body.bookmaker).length ? String(body.bookmaker || "").trim().toLowerCase() : String(body.bookmaker || "").trim().toLowerCase();

  // Server-to-server calls from the Fixturio Bot workflow authenticate with
  // the service key in the x-bot-key header and bypass the visitor meter:
  // the bot runs once a day from GitHub Actions, it is not a visitor.
  const isBot = Boolean((process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim())
    && String(req.headers["x-bot-key"] || "").trim() === String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();

  // ---- Free / read actions (need the key, cost no credits, not metered) ----
  try {
    if (a === "search") {
      if (!key()) { res.status(503).json({ error: "not_configured", message: "The bet-code service is not connected yet." }); return; }
      const r = await fetch(BASE + "/events/search", { method: "POST", headers: headers(), body: JSON.stringify({
        bookmaker: String(body.bookmaker || "sportybet").toLowerCase(),
        sport: String(body.sport || "football").toLowerCase(),
        queries: Array.isArray(body.queries) ? body.queries : [],
        include_markets: body.include_markets !== false,
        market_filter: Array.isArray(body.market_filter) ? body.market_filter : undefined,
        include_unbookable: false,
        detail: "agent"
      }) });
      return forward(res, r);
    }

    if (a === "resolve") {
      if (!key()) { res.status(503).json({ error: "not_configured", message: "The bet-code service is not connected yet." }); return; }
      const rt0 = Date.now(); // time budget: the upstream service can take a
      // minute per call when busy, so skip the extra fix-up rounds rather
      // than let the whole request hang past what a browser will wait for.
      body.picks = canonPicks(body.picks);
      let picks0 = body.picks;
      try { picks0 = await preSearch(body); } catch (e) { picks0 = body.picks; }
      const r = await fetch(BASE + "/resolve", { method: "POST", headers: headers(), body: JSON.stringify({
        bookmaker: String(body.bookmaker || "sportybet").toLowerCase(),
        picks: picks0,
        strict: body.strict !== false,
        accept_odds_change: !!body.accept_odds_change,
        detail: "agent"
      }) });
      const text = await r.text();
      let j = null;
      try { j = text ? JSON.parse(text) : null; } catch (e) {}
      if (r.ok && j && Array.isArray(j.picks) && j.summary && (j.summary.ambiguous || 0) > 0 && Date.now() - rt0 < 25000) {
        j = await autoResolve(body, j, picks0).catch(function () { return j; });
      }
      // The index holds duplicate fixture entries, some without prices. When
      // a pick we pinned by team match comes back market_missing, retry it
      // unpinned so the service's own search finds the priced copy. Free
      // upstream action, so the retry costs nothing.
      if (r.ok && j && Array.isArray(j.picks) && j.summary && ((j.summary.market_missing || 0) > 0 || (j.summary.failed || 0) > 0) && Date.now() - rt0 < 90000) {
        const retryPicks = picks0.map(function (p, i) {
          const q = Object.assign({}, p);
          const fp = j.picks[i] || {};
          if (fp.status === "resolved" && fp.event && fp.event.id) { q.event_id = fp.event.id; delete q.odds; }
          else if (q.event_id) { delete q.event_id; }
          return q;
        });
        const r3 = await mbcResolveOnce(Object.assign({}, body, { picks: retryPicks })).catch(function () { return null; });
        if (r3 && r3.summary && ((r3.summary.resolved || 0) > (j.summary.resolved || 0))) j = r3;
      }
      return sendParsed(res, r.status, j);
    }

    if (a === "track_get") {
      if (!key()) { res.status(503).json({ error: "not_configured", message: "The bet-code service is not connected yet." }); return; }
      const id = String(body.id || "").trim();
      if (!/^[A-Za-z0-9_-]+$/.test(id)) { res.status(400).json({ error: "Invalid track id." }); return; }
      const r = await fetch(BASE + "/track/" + encodeURIComponent(id), { headers: headers() });
      return forward(res, r);
    }

    if (a === "track_list") {
      if (!key()) { res.status(503).json({ error: "not_configured", message: "The bet-code service is not connected yet." }); return; }
      const st = String(body.status || "active");
      const r = await fetch(BASE + "/tracks?status=" + encodeURIComponent(st), { headers: headers() });
      return forward(res, r, "tracks");
    }

    if (a === "history") {
      if (!key()) { res.status(503).json({ error: "not_configured", message: "The bet-code service is not connected yet." }); return; }
      // Free upstream (0 credits). Cached 60 s so page loads never hammer it.
      if (histCache && Date.now() - histCache.at < 60000) { res.status(200).json({ data: histCache.data }); return; }
      const r = await fetch(BASE + "/history?limit=20", { headers: headers() });
      const j = await r.json().catch(function () { return null; });
      if (r.ok && j) { histCache = { at: Date.now(), data: j }; res.status(200).json({ data: j }); }
      else { res.status(r.status || 502).json(j || { error: "Could not load the conversion history." }); }
      return;
    }

    if (a === "track_stop") {
      if (!key()) { res.status(503).json({ error: "not_configured", message: "The bet-code service is not connected yet." }); return; }
      const id = String(body.id || "").trim();
      if (!/^[A-Za-z0-9_-]+$/.test(id)) { res.status(400).json({ error: "Invalid track id." }); return; }
      const r = await fetch(BASE + "/track/" + encodeURIComponent(id), { method: "DELETE", headers: headers() });
      return forward(res, r);
    }
  } catch (e) {
    res.status(502).json({ error: "The bet-code service is unreachable. Try again in a moment." });
    return;
  }

  // ---- Metered actions (cost upstream credits; 3 per visitor per day) ----
  if (!["convert", "convert_all", "bulk", "view", "view_image", "merge", "split", "track_start", "book"].includes(a)) {
    res.status(400).json({ error: "Unknown action." });
    return;
  }
  if (!key()) { res.status(503).json({ error: "not_configured", message: "The bet-code service is not connected yet." }); return; }

  // Basic per-action validation before anything is spent.
  const stakeRaw = stakeCode(body.code);
  const code = stakeRaw || cleanCode(body.code);
  if ((a === "convert" || a === "convert_all" || a === "view" || a === "view_image" || a === "split" || a === "track_start") && !stakeRaw && !/^[A-Z0-9]{4,32}$/.test(code)) {
    res.status(400).json({ error: "Enter a booking code (letters and numbers, 4-32 characters)." });
    return;
  }
  if ((a === "view" || a === "view_image" || a === "split" || a === "track_start" || a === "book") && !bk) {
    res.status(400).json({ error: "Choose a bookmaker." });
    return;
  }
  if (a === "merge") {
    const pairs = Array.isArray(body.pairs) ? body.pairs.filter(function (p) { return p && String(p.code || "").trim() && String(p.bookmaker || "").trim(); }) : [];
    if (pairs.length < 2 || pairs.length > 30) { res.status(400).json({ error: "Merge needs 2 to 30 codes." }); return; }
  }
  if (a === "split") {
    const count = parseInt(body.count, 10);
    if (!(count >= 2 && count <= 20)) { res.status(400).json({ error: "Split needs 2 to 20 parts." }); return; }
  }
  if (a === "bulk") {
    const codes = Array.isArray(body.codes) ? body.codes.map(cleanCode).filter(Boolean) : [];
    if (codes.length < 2 || codes.length > 4) { res.status(400).json({ error: "Bulk convert takes 2 to 4 codes per run." }); return; }
  }

  // Signed-in users pay per action from their wallet (frontend gate + charge),
  // so the anonymous 3/day IP meter does not apply to them; they get their own
  // abuse ceiling of WALLET_LIMIT metered actions a day instead.
  let walletUser = null;
  const tok = String(body.token || req.query.token || "");
  if (tok) { try { walletUser = await supa.who(tok, req.headers.host); } catch (e) { walletUser = null; } }
  if (!isBot) {
    if (walletUser) {
      if (await supa.hitRate("mbcu", walletUser.id, WALLET_LIMIT, 86400)) {
        res.status(429).json({ error: "You've reached today's action ceiling. Come back tomorrow.", left: 0, limit: WALLET_LIMIT });
        return;
      }
    } else if (await supa.hitRate("mbc", ip, DAILY_LIMIT, 86400)) {
      res.status(429).json({ error: "You've used your 3 free bet-code actions for today. Come back tomorrow.", left: 0, limit: DAILY_LIMIT });
      return;
    }
  }

  let spent = true; // a metered action counts only when the upstream served it
  try {
    const left = await remainingToday(ip);

    if (a === "convert") {
      const r = await fetch(BASE + "/convert", { method: "POST", headers: headers(), body: JSON.stringify({ code: code, from: String(body.from).toLowerCase(), to: String(body.to).toLowerCase() }) });
      if (r.status >= 400) spent = false;
      return forward(res, r, null, left);
    }
    if (a === "convert_all") {
      const r = await fetch(BASE + "/convert/all", { method: "POST", headers: headers(), body: JSON.stringify({ code: code, from: String(body.from).toLowerCase() }) });
      if (r.status >= 400) spent = false;
      return forward(res, r, null, left);
    }
    if (a === "bulk") {
      const r = await fetch(BASE + "/convert/bulk", { method: "POST", headers: headers(), body: JSON.stringify({ codes: body.codes.map(function (c) { return stakeCode(c) || cleanCode(c); }), from: String(body.from).toLowerCase(), to: String(body.to).toLowerCase() }) });
      if (r.status >= 400) spent = false;
      return forward(res, r, null, left);
    }
    if (a === "view") {
      const r = await fetch(BASE + "/view?code=" + encodeURIComponent(code) + "&bookmaker=" + encodeURIComponent(bk), { headers: headers(), signal: AbortSignal.timeout(50000) });
      if (r.status >= 400) spent = false;
      return forward(res, r, null, left);
    }
    if (a === "view_image") {
      const r = await fetch(BASE + "/view/image?code=" + encodeURIComponent(code) + "&bookmaker=" + encodeURIComponent(bk), { headers: headers(), signal: AbortSignal.timeout(50000) });
      if (r.ok) {
        const buf = Buffer.from(await r.arrayBuffer());
        res.setHeader("Content-Type", r.headers.get("content-type") || "image/png");
        res.status(200).send(buf);
      } else {
        spent = false;
        return forward(res, r, null, left);
      }
      return;
    }
    if (a === "merge") {
      const pairs = body.pairs.map(function (p) { return { bookmaker: String(p.bookmaker).toLowerCase(), code: cleanCode(p.code) }; });
      const r = await fetch(BASE + "/merge", { method: "POST", headers: headers(), body: JSON.stringify({ pairs: pairs, target: String(body.target || pairs[0].bookmaker).toLowerCase() }) });
      if (r.status >= 400) spent = false;
      return forward(res, r, null, left);
    }
    if (a === "split") {
      const payload = { code: code, bookmaker: bk, count: parseInt(body.count, 10), pattern: String(body.pattern || "equal"), order: String(body.order || "mixed") };
      if (payload.pattern === "target_odds" && body.target_odds) payload.target_odds = String(body.target_odds);
      if (payload.pattern === "custom" && Array.isArray(body.counts)) payload.counts = body.counts;
      const r = await fetch(BASE + "/split", { method: "POST", headers: headers(), body: JSON.stringify(payload) });
      if (r.status >= 400) spent = false;
      return forward(res, r, null, left);
    }
    if (a === "track_start") {
      const payload = { code: code, bookmaker: bk, mode: String(body.mode || "ticket") === "game" ? "game" : "ticket" };
      if (body.label) payload.label = String(body.label).slice(0, 60);
      const r = await fetch(BASE + "/track", { method: "POST", headers: headers(), body: JSON.stringify(payload) });
      if (r.status >= 400) spent = false;
      return forward(res, r, null, left);
    }
    if (a === "book") {
      const payload = { bookmaker: bk, strict: body.strict !== false, accept_odds_change: !!body.accept_odds_change };
      if (body.plan_id) payload.plan_id = String(body.plan_id);
      else if (Array.isArray(body.picks) && body.picks.length) payload.picks = canonPicks(body.picks);
      else { spent = false; res.status(400).json({ error: "Nothing to book yet." }); return; }
      if (Array.isArray(body.to) && body.to.length) payload.to = body.to.map(String);
      const r = await fetch(BASE + "/book", { method: "POST", headers: headers(), body: JSON.stringify(payload) });
      if (r.status >= 400) spent = false;
      return forward(res, r, null, left);
    }
  } catch (e) {
    spent = false;
    res.status(502).json({ error: "The bet-code service is unreachable. Try again in a moment.", left: await remainingToday(ip) });
  }
  if (!isBot && !spent) await refundMeter(walletUser ? "mbcu" : "mbc", walletUser ? walletUser.id : ip);
};

// Forward an upstream JSON response with friendly wording for the common
// failure states, and pass the real error details through untouched.
async function forward(res, r, listKey, left) {
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) {}
  return sendParsed(res, r.status, data, listKey, left, text);
}

async function sendParsed(res, status, data, listKey, left, raw) {
  const extra = typeof left === "number" ? { left: left } : {};
  if (status < 400) {
    res.status(200).json(Object.assign({ ok: true, data: data }, extra));
    return;
  }
  if (status === 401 || status === 403) {
    res.status(502).json(Object.assign({ error: "The bet-code service is not accepting our key right now." }, extra));
    return;
  }
  if (status === 402 || status === 429) {
    res.status(429).json(Object.assign({ error: "The bet-code service's daily credits are used up. Actions unlock again when the credits reset.", quota: true }, extra));
    return;
  }
  const msg = data && (typeof data.message === "string" ? data.message
    : typeof data.error === "string" ? data.error
    : data.error && typeof data.error.message === "string" ? data.error.message : "");
  let friendly = "The bet-code service could not complete that. Check the details and try again.";
  if (/slip_not_found|not found|no slip/i.test(msg)) friendly = "No slip found for that code on that bookmaker. Double-check both.";
  else if (/invalid|validation/i.test(msg)) friendly = "That request is missing something. Check the inputs and try again.";
  else if (/plan_expired/i.test(msg)) friendly = "The booking plan expired (plans last 10 minutes). Resolve the picks again.";
  else if (/plan_not_found/i.test(msg)) friendly = "That booking plan is gone. Resolve the picks again.";
  else if (/odds_changed/i.test(msg)) friendly = "A price moved since you resolved. Re-resolve, or allow odds changes.";
  else if (/games_not_bookable|not_bookable|book_unsupported|book_failed/i.test(msg)) friendly = "That bookmaker refused the booking. The details below say which picks failed.";
  else if (/unsupported_bookmaker/i.test(msg)) friendly = "That bookmaker is not supported for this action.";
  else if (/invalid_merge/i.test(msg)) friendly = "Merge needs 2 to 30 codes.";
  else if (/invalid_split_count/i.test(msg)) friendly = "Split needs 2 to 20 parts.";
  else if (/bookmaker_unavailable/i.test(msg)) friendly = "That bookmaker is unreachable right now. Try again in a moment.";
  res.status(200).json(Object.assign({ error: friendly + (msg ? " (" + msg.slice(0, 140) + ")" : ""), detail: data || (raw ? String(raw).slice(0, 400) : null) }, extra));
}

// Search + resolve + retry rounds all run inside one request.
module.exports.maxDuration = 60;
