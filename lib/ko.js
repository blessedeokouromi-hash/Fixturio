// KickoffAPI live adapter: today's matches mapped into the fixture shape the
// site already renders. Pacing lives here: one full-day call at most every
// 10 minutes (the live rule) while anything could be playing, live-only
// top-ups between those at most every 2 minutes, and zero calls when nobody
// is visiting or nothing could be playing. The free plan allows 100 calls a
// day; the adapter reads the plan's own daily-remaining response header and
// stops for the day once 10 calls are kept in reserve, handing the overlay
// back to the fallback provider in api/matches.js.
const KEY = process.env.KICKOFF_KEY;
const BASE = "https://api.kickoffapi.com/api/v2";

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

const LIVE_SHORTS = new Set(["1H", "2H", "HT", "ET", "BT", "P", "LIVE"]);
const FULL_MS = 600000;   // full-day refresh: 10 minutes
const LIVE_MS = 120000;   // live-only top-up between full refreshes
const DAILY_FLOOR = 10;   // daily calls kept in reserve before stopping

const state = { date: null, ts: 0, dataTs: 0, base: [], fromBuild: false,
  dailyLeft: null, blockedUntil: 0, last: null, lastErr: null, ov: null };

function normName(s) { return String(s || "").toLowerCase().replace(/[^a-z]/g, ""); }
function nameKey(m) { return normName(m.teams.home.name) + "|" + normName(m.teams.away.name); }

// KickoffAPI's team-crest .webp route currently serves one generic placeholder
// image for every team, while the plain .png route still serves the real crest.
// Rewrite at the source so every consumer gets a working crest URL.
function fixLogo(u) {
  return String(u || "").replace(
    /^(https:\/\/images\.kickoffapi\.com\/images\/teams\/[^?#]+)\.webp(?:\?.*)?$/,
    "$1.png"
  );
}

function mapMatch(m) {
  if (!m || !m.home || !m.home.name || !m.away || !m.away.name || !m.date) return null;
  const short = String((m.status && m.status.short) || "NS").toUpperCase();
  const g = m.score || {};
  return {
    fixture: {
      id: m.id,
      timestamp: Math.floor(new Date(m.date).getTime() / 1000),
      date: m.date,
      status: { short, elapsed: m.status && m.status.elapsed != null ? m.status.elapsed : null }
    },
    league: { id: (m.league && m.league.id) || "", name: (m.league && m.league.name) || "", country: leagueCountry(m.league && m.league.name), logo: "" },
    teams: {
      home: { id: m.home.id, name: m.home.name, logo: fixLogo(m.home.logo) },
      away: { id: m.away.id, name: m.away.name, logo: fixLogo(m.away.logo) }
    },
    goals: short === "NS"
      ? { home: null, away: null }
      : { home: g.home != null ? g.home : null, away: g.away != null ? g.away : null }
  };
}

async function raw(url) {
  if (Date.now() < state.blockedUntil) throw new Error("kickoff paused until daily reset");
  const r = await fetch(BASE + url, { headers: { "x-api-key": KEY }, signal: AbortSignal.timeout(8000) });
  const left = parseInt(r.headers.get("x-ratelimit-daily-remaining"), 10);
  const reset = parseInt(r.headers.get("x-ratelimit-daily-reset"), 10);
  if (!isNaN(left)) state.dailyLeft = left;
  if (r.status === 429 || (!isNaN(left) && left <= DAILY_FLOOR)) {
    state.blockedUntil = !isNaN(reset) && reset * 1000 > Date.now() ? reset * 1000 : Date.now() + 36e5;
    throw new Error(r.status === 429 ? "kickoff 429" : "kickoff daily floor reached");
  }
  if (!r.ok) throw new Error("kickoff " + r.status);
  const d = await r.json();
  state.last = { at: Date.now(), n: ((d && d.data) || []).length };
  return (d.data || []).map(mapMatch).filter(Boolean);
}

async function fullFetch(date) {
  return raw("/fixtures?date=" + date + "&limit=500");
}

async function liveFetch() {
  return raw("/fixtures?live=1&limit=500");
}

const DONE_SHORTS = new Set(["FT", "AET", "PEN", "PST", "CANC", "ABD", "AWD", "WO"]);
function couldBeLive(now) {
  // Only spend a call when something can actually change: a match in play,
  // or one kicking off within the hour (delays included). Finished or
  // called-off matches can never come back, so they stop burning the day's
  // allowance; matches stuck as "not started" are the rescue's job.
  const soon = now + 20 * 60000;
  return state.base.some(m => {
    const f = m && m.fixture;
    if (!f) return false;
    const st = f.status && f.status.short;
    if (LIVE_SHORTS.has(st)) return true;
    const ko = (f.timestamp || 0) * 1000;
    if (!ko || DONE_SHORTS.has(st)) return false;
    return ko >= now - 60 * 60000 && ko <= soon;
  });
}

// Spread the day's allowance across the whole day instead of spending it by
// mid-afternoon: each gap grows with how many calls are left versus the time
// left before the plan resets, so the last call lands near the reset and the
// evening stays covered. Live top-ups stay quick while the allowance is
// healthy, then follow the same budget exactly.
function gaps(now) {
  const reset = new Date(now); reset.setUTCHours(24, 0, 0, 0);
  const msLeft = Math.max(120000, reset.getTime() - now);
  const left = state.dailyLeft;
  const per = left && left > 0 ? msLeft / left : FULL_MS;
  return {
    full: Math.min(Math.max(per, FULL_MS), 6 * 3600000),
    live: left && left > 30 ? Math.max(LIVE_MS, Math.min(per, FULL_MS)) : Math.max(LIVE_MS, per)
  };
}

function overlay(rows, date) {
  // Name matching, with a same-day kickoff check so two clubs meeting again
  // on another date can never steal each other's score.
  const byKey = new Map(state.base.map((m, i) => [nameKey(m), i]));
  const day0 = new Date(date + "T00:00:00Z").getTime();
  let applied = 0, missed = 0;
  for (const r of rows) {
    const koMs = (r.fixture.timestamp || 0) * 1000;
    if (!koMs || koMs < day0 - 6 * 3600000 || koMs >= day0 + 30 * 3600000) { missed++; continue; }
    const i = byKey.get(nameKey(r));
    if (i == null) { missed++; continue; }
    applied++;
    const t = state.base[i];
    t.fixture.status = r.fixture.status;
    t.goals = r.goals;
  }
  state.ov = { applied, missed };
}

async function snapshot(date, baseResponse, baseGenerated) {
  const now = Date.now();
  if (state.date !== date) { state.date = date; state.ts = 0; state.dataTs = 0; state.base = []; state.fromBuild = false; }
  if (baseResponse && baseResponse.length && !state.fromBuild) {
    // The daily build's list takes over as the base; ids and leagues stay
    // the build's from here on.
    state.base = baseResponse.map(m => m && m.fixture && m.teams ? m : null).filter(Boolean);
    state.fromBuild = true;
    state.ts = 0;
    state.dataTs = 0;
  }
  if (!baseResponse && state.fromBuild) { state.fromBuild = false; state.ts = 0; state.dataTs = 0; }
  const age = now - state.ts;
  state.lastErr = null;
  const G = gaps(now);
  if (!KEY) {
    state.lastErr = "no key";
  } else if (age >= G.full && (couldBeLive(now) || !state.base.length)) {
    try {
      const full = await fullFetch(date);
      if (!state.fromBuild || !state.base.length) { state.base = full; state.fromBuild = false; }
      else overlay(full, date);
      state.ts = now;
      state.dataTs = now;
    } catch (e) { state.lastErr = String(e && e.message || e); state.ts = now; }
  } else if (age >= G.live && couldBeLive(now)) {
    try {
      const live = await liveFetch();
      if (live.length) overlay(live, date);
      state.ts = now;
      state.dataTs = now;
    } catch (e) { state.lastErr = String(e && e.message || e); state.ts = now; }
  }
  return {
    date,
    generated: new Date(state.dataTs || (state.fromBuild ? baseGenerated : 0) || now).toISOString(),
    source: state.fromBuild ? "build+kickoff" : "kickoff",
    response: state.base
  };
}

function diag() {
  return { ts: state.ts, date: state.date, fromBuild: state.fromBuild, baseLen: state.base.length,
    last: state.last || null, dailyLeft: state.dailyLeft, blockedUntil: state.blockedUntil,
    lastErr: state.lastErr || null, ov: state.ov || null };
}
module.exports = { snapshot, LIVE_SHORTS, diag, nameKey, fixLogo };
