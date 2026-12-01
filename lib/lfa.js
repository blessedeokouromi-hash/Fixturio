// Live Football API adapter (live-football-api.com): the whole day's matches
// in ONE credit-metered call. Every /matches response already carries live
// status and scores, so there is no separate live poll: the pacing below
// costs exactly one credit per refresh, at most every 10 minutes (the site's
// live rule), zero calls when nothing is playing or nobody is visiting.
// The key sits in the Vercel env FOOTBALL_API_KEY, never in published code.
const KEY = process.env.FOOTBALL_API_KEY;
const BASE = "https://live-football-api.com/api/v1";

const LIVE_SHORTS = new Set(["1H", "2H", "HT", "ET", "BT", "P", "LIVE"]);
const DONE_SHORTS = new Set(["FT", "AET", "PEN"]);

function shortStatus(m) {
  const st = m.status || {};
  const state = String(st.state || "").toLowerCase();
  const stat = String(st.status || "").toLowerCase();
  const disp = String(st.display || "");
  if (st.is_live || state === "inplay" || stat === "live") {
    if (disp.trim().toUpperCase() === "HT") return "HT";
    return "LIVE";
  }
  if (state === "postgame" || stat === "finished") return "FT";
  if (state === "postponed" || stat.indexOf("postpone") >= 0) return "PST";
  if (state === "cancelled" || state === "canceled" || stat.indexOf("cancel") >= 0) return "CANC";
  if (state === "abandoned") return "ABD";
  if (state === "suspended" || state === "interrupted") return "SUSP";
  return "NS";
}

function minuteOf(m) {
  const disp = m.status && m.status.display ? String(m.status.display) : "";
  if (!disp) return null;
  const up = disp.trim().toUpperCase();
  if (up === "HT" || up === "FT") return null;
  if (/^\d{1,2}:\d{2}$/.test(up)) return null; /* kickoff time, not a minute */
  const n = parseInt(disp.replace(/[^0-9]/g, ""), 10);
  return isNaN(n) ? null : n;
}

function goalsOf(m, short) {
  if (short === "NS" || short === "PST" || short === "CANC") return { home: null, away: null };
  const h = m.home && m.home.score != null && m.home.score !== "" ? parseInt(m.home.score, 10) : null;
  const a = m.away && m.away.score != null && m.away.score !== "" ? parseInt(m.away.score, 10) : null;
  return { home: isNaN(h) ? null : h, away: isNaN(a) ? null : a };
}

function mapMatch(m) {
  if (!m || !m.home || !m.home.name || !m.away || !m.away.name || !m.league) return null;
  const short = shortStatus(m);
  const ko = String(m.kickoff || "");
  let ts = null;
  if (/^\d{1,2}:\d{2}$/.test(ko) && m.date) {
    const hh = ko.length === 4 ? "0" + ko : ko;
    const t = new Date(m.date + "T" + hh + ":00Z").getTime();
    if (!isNaN(t)) ts = Math.floor(t / 1000);
  }
  return {
    fixture: {
      id: m.id,
      timestamp: ts,
      date: ts ? new Date(ts * 1000).toISOString() : null,
      status: { short, elapsed: minuteOf(m) }
    },
    league: { id: "lfa_" + m.league.id, name: m.league.name || "", country: m.league.country || "", logo: "" },
    teams: {
      home: { id: m.home.id, name: m.home.name, logo: m.home.logo || "" },
      away: { id: m.away.id, name: m.away.name, logo: m.away.logo || "" }
    },
    goals: goalsOf(m, short)
  };
}

async function fullFetch(date) {
  if (!KEY) throw new Error("lfa no key");
  const r = await fetch(BASE + "/matches?api_key=" + encodeURIComponent(KEY) + "&date=" + date, {
    signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) throw new Error("lfa " + r.status);
  const d = await r.json();
  state.lastCredits = d.credits_remaining != null ? d.credits_remaining : null;
  if (!d || !d.success) throw new Error("lfa " + ((d && d.message) || "failed"));
  return ((d.data && d.data.matches) || []).map(mapMatch).filter(Boolean);
}

// Working snapshot held in function memory (survives between warm requests;
// a cold start simply costs one extra call). When the daily build already
// produced the day's list, that list is the base and this API only overlays
// statuses and scores by team-name matching, so match ids (and votes) stay
// the build's; otherwise this API provides the list itself.
const state = { date: null, ts: 0, base: [], fromBuild: false, lastFetch: null, lastCredits: null, ov: null, lastList: null };

function normName(s) { return String(s || "").toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim(); }
const MARKERS = new Set(["w", "women", "woman", "u16", "u17", "u18", "u19", "u20", "u21", "u23", "ii", "b"]);
function teamTokens(s) {
  return normName(s).split(" ").filter(t => t && t.length > 1 && !MARKERS.has(t));
}
function tokensOf(m) { return { h: teamTokens(m.teams.home.name), a: teamTokens(m.teams.away.name) }; }
function tierSide(build, prov) {
  const b = build.join(""), p = prov.join("");
  if (!b || !p) return 0;
  if (b === p) return 3;
  if (b.length >= 5 && p.length >= 5 && (b.indexOf(p) >= 0 || p.indexOf(b) >= 0)) return 2;
  const n = Math.min(b.length, p.length);
  if (n >= 6 && b.slice(0, n) === p.slice(0, n)) return 1;
  return 0;
}
function pairTier(bTok, pTok) {
  const h = tierSide(bTok.h, pTok.h), a = tierSide(bTok.a, pTok.a);
  return (h && a) ? Math.min(h, a) : 0;
}
function nameKey(m) { return normName(m.teams.home.name) + "|" + normName(m.teams.away.name); }

function couldBeLive(now) {
  // The live rule: while any match of the day has kicked off (or is 20 minutes
  // from kickoff) and has not reached a final result, refresh every 10 minutes.
  // Kickoff time may live in fixture.timestamp OR fixture.date (the build files
  // only carry date), so parse both; without this the gate never opened and
  // the day stayed "not started" all morning.
  return state.base.some(m => {
    const f = m.fixture;
    const s = f.status.short;
    if (LIVE_SHORTS.has(s)) return true;
    if (DONE_SHORTS.has(s) || s === "PST" || s === "CANC" || s === "ABD") return false;
    let ko = (f.timestamp || 0) * 1000;
    if (!ko && f.date) { const t = Date.parse(f.date); if (!isNaN(t)) ko = t; }
    if (!ko) return false;
    return ko <= now + 20 * 60000;
  });
}

function overlay(list) {
  state.ov = { applied: 0, missed: 0, fuzzy: 0 };
  const byId = new Map(state.base.map((m, i) => [m.fixture.id, i]));
  const byKey = new Map(state.base.map((m, i) => [nameKey(m), i]));
  const toks = state.base.map(tokensOf);
  for (const b of list) {
    let i = byId.get(b.fixture.id);
    if (i == null && state.fromBuild) i = byKey.get(nameKey(b));
    if (i == null && state.fromBuild) {
      const pTok = tokensOf(b);
      let best = 0, bestIdx = -1;
      for (let k = 0; k < toks.length; k++) {
        const t = pairTier(toks[k], pTok);
        if (t > best) { best = t; bestIdx = k; if (t === 3) break; }
      }
      if (bestIdx >= 0 && best > 0) { i = bestIdx; state.ov.fuzzy++; }
    }
    if (i == null) { state.ov.missed++; continue; }
    state.ov.applied++;
    const t = state.base[i];
    if (t.fixture.status.short === b.fixture.status.short && t.goals.home === b.goals.home && t.goals.away === b.goals.away && t.fixture.status.elapsed === b.fixture.status.elapsed) continue;
    t.fixture.status = b.fixture.status;
    t.goals = b.goals;
  }
}

async function snapshot(date, baseResponse) {
  const now = Date.now();
  if (state.date !== date) { state.date = date; state.ts = 0; state.base = []; }
  if (baseResponse && baseResponse.length && !state.fromBuild) {
    state.base = baseResponse.map(m => m && m.fixture && m.teams ? m : null).filter(Boolean);
    state.fromBuild = true;
    state.ts = 0;
  }
  if (!baseResponse && state.fromBuild) { state.fromBuild = false; state.ts = 0; }
  const age = now - state.ts;
  try {
    if (!state.base.length || (age >= 600000 && couldBeLive(now))) {
      const full = await fullFetch(date);
      state.lastFetch = { at: now, n: full.length };
      state.lastList = full.slice(0, 40);
      if (!state.fromBuild || !state.base.length) { state.base = full; state.fromBuild = false; }
      else overlay(full);
      state.ts = now;
      state.lastErr = null;
    }
  } catch (e) {
    state.lastErr = String((e && e.message) || e);
    if (!state.base.length) throw e;
  }
  return {
    date,
    generated: new Date(state.ts || now).toISOString(),
    source: state.fromBuild ? "build+lfa" : "lfa",
    response: state.base
  };
}

function diag() {
  const sample = (state.lastList || []).slice(0, 25).map(m => ({
    home: m.teams.home.name, away: m.teams.away.name, st: m.fixture.status.short,
    min: m.fixture.status.elapsed, g: m.goals.home + "-" + m.goals.away, ko: m.fixture.date
  }));
  return { ts: state.ts, date: state.date, fromBuild: state.fromBuild, baseLen: state.base.length,
    lastFetch: state.lastFetch || null, credits: state.lastCredits, ov: state.ov || null,
    lastErr: state.lastErr || null, lfaSample: sample };
}
module.exports = { snapshot, LIVE_SHORTS, DONE_SHORTS, diag };
