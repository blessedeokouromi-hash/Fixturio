// BigBalls adapter: the day's soccer matches mapped into the fixture shape
// the site already renders. The pacing lives in api/matches.js:
// full day every 10 minutes, live matches merged in every minute while
// anything is actually playing, and zero calls when nobody is visiting.
const KEY = process.env.BIGBALLS_KEY;
const BASE = "https://api.bigballsdata.com/v1";

// League-country rescue: BigBalls and KickoffAPI rows carry no country, which
// blanked the country labels under every league card once api-sports was
// suspended. data/league-countries.json is a league-name to country map
// banked from api-sports history, unambiguous names only: a name seen in two
// countries stays blank, never guessed.
let LG_COUNTRIES = null;
try { LG_COUNTRIES = require("../data/league-countries.json"); } catch (e) {}
function normLeagueKey(s) {
  let t = String(s || "");
  try { t = t.normalize("NFKD").replace(/[\u0300-\u036f]/g, ""); } catch (e) {}
  return t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
function leagueCountry(name) {
  if (!LG_COUNTRIES) return "";
  const k = normLeagueKey(name);
  return (k && LG_COUNTRIES[k]) || "";
}

const SHORT = {
  scheduled: "NS", not_started: "NS", tbd: "NS", pre_match: "NS",
  first_half: "1H", halftime: "HT", half_time: "HT", second_half: "2H",
  extra_time: "ET", penalties: "P", penalty_shootout: "P",
  in_progress: "LIVE", in_play: "LIVE", live: "LIVE", playing: "LIVE",
  finished: "FT", full_time: "FT", finished_aet: "AET", finished_pen: "PEN",
  postponed: "PST", cancelled: "CANC", canceled: "CANC", abandoned: "ABD", suspended: "SUSP"
};

const LIVE_SHORTS = new Set(["1H", "2H", "HT", "ET", "BT", "P", "LIVE"]);
const DONE_SHORTS = new Set(["FT", "AET", "PEN"]);

function shortStatus(s) {
  if (!s) return "NS";
  const k = String(s).toLowerCase().replace(/[\s-]+/g, "_");
  if (SHORT[k]) return SHORT[k];
  if (k.indexOf("postpone") >= 0) return "PST";
  if (k.indexOf("cancel") >= 0) return "CANC";
  if (k.indexOf("finish") >= 0 || k.indexOf("full_time") >= 0) return "FT";
  if (k.indexOf("half") >= 0 || k.indexOf("live") >= 0 || k.indexOf("progress") >= 0 || k.indexOf("play") >= 0) return "LIVE";
  return String(s).toUpperCase();
}

function minuteOf(m) {
  const cands = [m.minute, m.elapsed, m.clock, m.game_minute];
  for (const c of cands) {
    if (c == null) continue;
    const n = parseInt(String(c).replace(/[^0-9]/g, ""), 10);
    if (!isNaN(n)) return n;
  }
  return null;
}

function goalsOf(m, short) {
  if (short === "NS") return { home: null, away: null };
  const s = m.score;
  let gh = null, ga = null;
  if (Array.isArray(s)) { gh = s[0]; ga = s[1]; }
  else if (s && typeof s === "object") {
    if (s.home != null || s.away != null) { gh = s.home; ga = s.away; }
    else if (s.current) { gh = s.current.home; ga = s.current.away; }
    else if (s.home_score != null) { gh = s.home_score; ga = s.away_score; }
  }
  if (gh === undefined) gh = null;
  if (ga === undefined) ga = null;
  return { home: gh, away: ga };
}

function mapMatch(m) {
  if (!m || !m.home || !m.home.name || !m.away || !m.away.name || !m.kickoff_utc) return null;
  const short = shortStatus(m.status);
  const g = goalsOf(m, short);
  return {
    fixture: {
      id: m.id,
      timestamp: Math.floor(new Date(m.kickoff_utc).getTime() / 1000),
      date: m.kickoff_utc,
      status: { short, elapsed: minuteOf(m) }
    },
    league: {
      id: String(m.league || "").toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      name: m.league || "", country: leagueCountry(m.league), logo: ""
    },
    teams: {
      home: { id: m.home.id, name: m.home.name, logo: m.home.logo_url || "" },
      away: { id: m.away.id, name: m.away.name, logo: m.away.logo_url || "" }
    },
    goals: g
  };
}

async function raw(params, endpoint) {
  // No nonce: unknown params may narrow the provider filter (2026-11-30 the
  // nonce correlated with a full-day fetch returning 3 rows and the live
  // filter returning 0), and their cached reads absorb our polling cadence.
  const qs = Object.entries(params).map(([k, v]) => k + "=" + encodeURIComponent(v)).join("&");
  const r = await fetch(BASE + (endpoint || "/matches") + "?" + qs, {
    headers: { Authorization: "Bearer " + KEY },
    signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) throw new Error("bigballs " + r.status);
  const d = await r.json();
  state.lastMeta = (d && d.meta) || null;
  return d || {};
}

// 2026-12-03 evening: the stored feed returned only 9 rows for the day while
// the live /matches feed carries the full day (Tottenham-Fulham verified in
// it by the probe), so /matches is tried first and /stored/matches stays as
// the fallback when the live feed errors or comes back empty.
async function dayCall(params) {
  try {
    const d = await raw(params, "/matches");
    if (d && d.data && d.data.length) { state.lastEndpoint = "/matches"; state.lastStoredErr = null; return d; }
  } catch (e) { state.lastMatchesErr = String(e && e.message || e); }
  try {
    const d = await raw(params, "/stored/matches");
    if (d && d.data && d.data.length) { state.lastEndpoint = "/stored/matches"; return d; }
  } catch (e) { state.lastStoredErr = String(e && e.message || e); }
  state.lastEndpoint = "/matches";
  return await raw(params, "/matches");
}

async function fullFetch(date) {
  const LIMIT = 200, MAX_PAGES = 10;
  const out = [];
  for (let off = 0; off < LIMIT * MAX_PAGES; off += LIMIT) {
    const arr = (await dayCall({ sport: "football", date, limit: LIMIT, offset: off })).data || [];
    out.push(...arr);
    if (arr.length < LIMIT) break;
  }
  return out.map(mapMatch).filter(Boolean);
}

async function liveFetch(date) {
  // Filter locally instead of trusting a status filter: a mismatched status
  // value would silently hide live games, and the stored day read already
  // carries live statuses. Same call count, just a bigger payload.
  const full = await fullFetch(date);
  return full.filter(m => LIVE_SHORTS.has(m.fixture.status.short));
}

// Working snapshot held in function memory (survives between warm
// requests; a cold start simply costs one extra full fetch). When the
// daily build already produced the day's list, that list is the base and
// BigBalls only overlays statuses and scores, so match ids (and votes)
// stay the build's; otherwise BigBalls provides the list itself.
const state = { date: null, ts: 0, base: [], fromBuild: false };

function normName(s) { return String(s || "").toLowerCase().replace(/[^a-z]/g, ""); }
function nameKey(m) { return normName(m.teams.home.name) + "|" + normName(m.teams.away.name); }

function matchWindow(date) {
  const start = new Date(date + "T00:00:00Z").getTime();
  return [start, start + 86400000];
}

function couldBeLive(now) {
  const win = [now - 3.5 * 3600000, now + 20 * 60000];
  return state.base.some(m => {
    const f = m.fixture;
    if (LIVE_SHORTS.has(f.status.short)) return true;
    const ko = (f.timestamp || 0) * 1000;
    if (!ko) return false;
    if (DONE_SHORTS.has(f.status.short) || f.status.short === "NS") return ko >= win[0] && ko <= win[1];
    return ko >= now - 5 * 3600000 && ko <= win[1];
  });
}

function overlay(bbsList) {
  state.ov = { applied: 0, missed: 0 };
  const byKey = new Map(state.base.map((m, i) => [nameKey(m), i]));
  const byId = new Map(state.base.map((m, i) => [m.fixture.id, i]));
  for (const b of bbsList) {
    let i = byId.get(b.fixture.id);
    if (i == null && state.fromBuild) i = byKey.get(nameKey(b));
    if (i == null) { state.ov.missed++; continue; }
    state.ov.applied++;
    const t = state.base[i];
    if (t.fixture.status.short === b.fixture.status.short && (t.goals.home === b.goals.home) && (t.goals.away === b.goals.away) && t.fixture.status.elapsed === b.fixture.status.elapsed) continue;
    t.fixture.status = b.fixture.status;
    t.goals = b.goals;
  }
}

async function snapshot(date, baseResponse) {
  const now = Date.now();
  if (state.date !== date) { state.date = date; state.ts = 0; state.base = []; }
  if (baseResponse && baseResponse.length && !state.fromBuild) {
    // The daily build's list takes over as the base; ids and leagues stay
    // the build's from here on.
    state.base = baseResponse.map(m => m && m.fixture && m.teams ? m : null).filter(Boolean);
    state.fromBuild = true;
    state.ts = 0;
  }
  if (!baseResponse && state.fromBuild) { state.fromBuild = false; state.ts = 0; }
  const age = now - state.ts;
  try {
    if (!state.base.length || age >= 600000) {
      const full = await fullFetch(date);
      state.lastFull = { at: now, n: full.length };
      if (!state.fromBuild || !state.base.length) { state.base = full; state.fromBuild = false; }
      else overlay(full);
      state.ts = now;
    } else if (age >= 60000 && couldBeLive(now)) {
      const live = await liveFetch(date);
      state.lastLive = { at: now, n: live.length };
      if (live.length) {
        if (state.fromBuild) overlay(live);
        else {
          const [w0, w1] = matchWindow(date);
          const idx = new Map(state.base.map((m, i) => [m.fixture.id, i]));
          for (const l of live) {
            const ko = (l.fixture.timestamp || 0) * 1000;
            if (idx.has(l.fixture.id)) state.base[idx.get(l.fixture.id)] = l;
            else if (ko >= w0 && ko < w1) { idx.set(l.fixture.id, state.base.length); state.base.push(l); }
          }
        }
      }
      state.ts = now;
    }
  } catch (e) {
    if (!state.base.length) throw e;
  }
  return {
    date,
    generated: new Date(state.ts || now).toISOString(),
    source: state.fromBuild ? "build+bigballs" : "bigballs",
    response: state.base
  };
}

function diag() {
  return { ts: state.ts, date: state.date, fromBuild: state.fromBuild, baseLen: state.base.length,
    lastFull: state.lastFull || null, lastLive: state.lastLive || null, ov: state.ov || null,
    endpoint: state.lastEndpoint || null, storedErr: state.lastStoredErr || null, meta: state.lastMeta || null };
}
module.exports = { snapshot, LIVE_SHORTS, DONE_SHORTS, diag, raw, fullFetch, liveFetch, nameKey };
