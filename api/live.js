// Live Match Centre endpoint: match detail, events, statistics and league
// standings, all behind one Vercel function (the Hobby plan's 12-function
// cap leaves exactly one slot, so this file is the whole surface).
// The provider is BigBalls' free tier (2,000 requests/day). Every read is
// cached in function memory with a TTL, concurrent requests for the same
// match share one upstream call, and a daily counter pauses detail reads
// well before the quota runs out, so a busy day can never suspend the key.
// The key stays in the Vercel env; it never reaches the frontend.
const fb = require("../lib/football");
const bbs = require("../lib/bbs");

const BASE = "https://api.bigballsdata.com/v1";
const KEY = process.env.BIGBALLS_KEY;
const FETCH_MS = 9000;
const DETAIL_TTL_LIVE = 60000;      // while the match is in play
const DETAIL_TTL_DONE = 900000;     // finished: events and stats settle
const DETAIL_TTL_PRE = 600000;      // not started yet
const STANDINGS_TTL = 600000;       // ten minutes, per league
const LEAGUES_TTL = 86400000;       // the league list moves once a season
const USAGE_TTL = 21600000;         // quota check every six hours
const RESOLVE_TTL = 21600000;       // name -> provider id mapping
const DAILY_CAP = parseInt(process.env.LIVE_BBS_CAP || "1500", 10);
const SAFETY_FLOOR = 200;           // keep this many provider calls unused

const mem = {
  day: null, used: 0,               // UTC-day request counter
  detail: new Map(),                // providerId -> {at, until, body}
  inflight: new Map(),              // providerId -> Promise
  standings: new Map(),             // leagueCode -> {at, body}
  leagues: null,                    // {at, rows}
  usage: null,                      // {at, body}
  resolve: new Map(),               // nameKey|date -> {at, id}
  rows: { date: null, ts: 0, list: [] }, // paced day snapshot for id resolution
  asDay: null, asUsed: 0             // api-sports fallback request counter
};

function utcDay() { return new Date().toISOString().slice(0, 10); }
function budgetOK() {
  if (mem.day !== utcDay()) { mem.day = utcDay(); mem.used = 0; }
  return mem.used < DAILY_CAP;
}
function count() { if (mem.day !== utcDay()) { mem.day = utcDay(); mem.used = 0; } mem.used++; }

async function get(path) {
  if (!KEY) throw new Error("nokey");
  const r = await fetch(BASE + path, {
    headers: { Authorization: "Bearer " + KEY },
    signal: AbortSignal.timeout(FETCH_MS)
  });
  count();
  let j = null;
  try { j = await r.json(); } catch (e) {}
  if (!r.ok) {
    const err = new Error("bbs " + r.status);
    err.status = r.status;
    err.body = j;
    throw err;
  }
  return j || {};
}

async function usage() {
  if (mem.usage && Date.now() - mem.usage.at < USAGE_TTL) return mem.usage.body;
  try {
    const j = await get("/usage");
    mem.usage = { at: Date.now(), body: (j && j.data) || null };
  } catch (e) { /* keep the old read; a failed check never blocks data */ }
  return mem.usage ? mem.usage.body : null;
}

function quotaFloorOK(u) {
  if (!u) return true; // unknown quota: the counter above is the guard
  const rem = typeof u.remaining_today === "number" ? u.remaining_today : null;
  return rem == null ? true : rem >= SAFETY_FLOOR;
}

// ---- day snapshot used to resolve a build id (numeric) into the provider's
// own id. Paced like lib/bbs: full day at most every 10 minutes, live list
// at most every 60 seconds while something could be playing, and nothing
// when nobody asks.
async function ensureRows(date) {
  const now = Date.now();
  const st = mem.rows;
  if (st.date !== date) { st.date = date; st.ts = 0; st.list = []; }
  const age = now - st.ts;
  if (!st.list.length || age >= 600000) {
    const full = await bbs.fullFetch(date);
    st.list = full; st.ts = now;
    return;
  }
  if (age >= 60000 && st.list.some(function (m) {
    const s = m.fixture && m.fixture.status;
    return s && (fb.LIVE_SHORTS.indexOf(s.short) >= 0 || (s.short === "NS" && Math.abs((s.ts || 0)) === 0));
  })) {
    // cheap live overlay: refresh the live slice only
    try {
      const live = await bbs.liveFetch(date);
      const idx = new Map(st.list.map(function (m, i) { return [m.fixture.id, i]; }));
      for (const l of live) { if (idx.has(l.fixture.id)) st.list[idx.get(l.fixture.id)] = l; }
      st.ts = now;
    } catch (e) { /* keep the snapshot as is */ }
  }
}

function findByName(date, home, away) {
  const key = home.toLowerCase().replace(/[^a-z]/g, "") + "|" + away.toLowerCase().replace(/[^a-z]/g, "");
  const cached = mem.resolve.get(date + "|" + key);
  if (cached && Date.now() - cached.at < RESOLVE_TTL) return cached.id;
  // 2026-12-03: the provider names teams longer than the site's slugs
  // ("Tottenham Hotspur" vs "tottenham"), so an exact key match starves
  // name resolution. Match on containment in both directions instead, and
  // accept whatever id shape the provider row carries (detail reads go to
  // the same provider).
  const hit = mem.rows.list.find(function (m) {
    const k = fb.nameKey(m);
    if (k === key) return true;
    const p = k.split("|");
    const h = key.split("|")[0], a = key.split("|")[1];
    return p.length === 2 &&
      (p[0].indexOf(h) >= 0 || h.indexOf(p[0]) >= 0) &&
      (p[1].indexOf(a) >= 0 || a.indexOf(p[1]) >= 0);
  });
  if (hit) mem.resolve.set(date + "|" + key, { at: Date.now(), id: hit.fixture.id });
  return hit ? hit.fixture.id : null;
}

function detailTTL(statusShort) {
  if (fb.LIVE_SHORTS.indexOf(statusShort) >= 0) return DETAIL_TTL_LIVE;
  if (fb.DONE_SHORTS.indexOf(statusShort) >= 0) return DETAIL_TTL_DONE;
  return DETAIL_TTL_PRE;
}

async function loadDetail(pid) {
  const hit = mem.detail.get(pid);
  if (hit && Date.now() - hit.at < hit.until) return { body: hit.body, cached: true };
  const running = mem.inflight.get(pid);
  if (running) return { body: await running, cached: true };
  const job = (async function () {
    const sum = await get("/matches/" + pid);                       // summary: status/score/linescore/extras
    let ev = null, stats = null, evNote = null, statsNote = null;
    try {
      const e = await get("/matches/" + pid + "/events?type=goals");
      ev = fb.normalizeEvents(e);
      if (e && e.meta && e.meta.coverage === false && (!ev || !ev.length)) {
        evNote = (e.meta.message || "This league's minute-by-minute events are not covered yet.");
      }
    } catch (e) { evNote = e.status === 403 ? "Full minute-by-minute events need a higher provider plan." : "Events are temporarily unavailable."; }
    try {
      const s = await get("/matches/" + pid + "/statistics");
      stats = fb.normalizeStatistics(s);
      if (s && s.meta && s.meta.available === false && (!stats || !stats.length)) {
        statsNote = (s.meta.note || "Team statistics for this match are not available yet.");
      }
    } catch (e) { statsNote = "Statistics are temporarily unavailable."; }
    const d = sum && sum.data ? sum.data : null;
    if (!d) throw new Error("no_detail");
    const short = bbsShort(d.status);
    const body = {
      ok: true,
      fixture: { id: d.id, timestamp: Math.floor(new Date(d.kickoff_utc).getTime() / 1000), date: d.kickoff_utc, status: { short, elapsed: null } },
      league: { name: d.league || "", country: "" },
      teams: {
        home: { id: d.home && d.home.id, name: d.home && d.home.name, logo: fxLogo(d.home && d.home.logo_url) },
        away: { id: d.away && d.away.id, name: d.away && d.away.name, logo: fxLogo(d.away && d.away.logo_url) }
      },
      goals: goalsOf(d),
      linescore: d.linescore || null,
      extras: { attendance: d.attendance || null, broadcast: d.broadcast || null, round: d.round || null },
      events: ev || [],
      eventsNote: evNote,
      stats: stats || [],
      statsNote: statsNote,
      generated: new Date().toISOString()
    };
    mem.detail.set(pid, { at: Date.now(), until: detailTTL(short), body: body });
    return body;
  })();
  mem.inflight.set(pid, job);
  try { return { body: await job, cached: false }; }
  finally { mem.inflight.delete(pid); }
}

function bbsShort(s) {
  if (!s) return "NS";
  const k = String(s).toLowerCase().replace(/[\s-]+/g, "_");
  const map = {
    scheduled: "NS", not_started: "NS", tbd: "NS", pre_match: "NS",
    first_half: "1H", halftime: "HT", half_time: "HT", second_half: "2H",
    extra_time: "ET", break_in_extra_time: "BT", penalties: "P", penalty_shootout: "P",
    in_progress: "LIVE", in_play: "LIVE", live: "LIVE", playing: "LIVE",
    finished: "FT", full_time: "FT", finished_aet: "AET", finished_pen: "PEN",
    postponed: "PST", cancelled: "CANC", canceled: "CANC", abandoned: "ABD", suspended: "SUSP"
  };
  if (map[k]) return map[k];
  if (k.indexOf("postpone") >= 0) return "PST";
  if (k.indexOf("cancel") >= 0) return "CANC";
  if (k.indexOf("finish") >= 0 || k.indexOf("full_time") >= 0) return "FT";
  if (k.indexOf("half") >= 0 || k.indexOf("live") >= 0 || k.indexOf("progress") >= 0 || k.indexOf("play") >= 0) return "LIVE";
  return String(s).toUpperCase();
}

function goalsOf(d) {
  const s = d && d.score;
  let h = null, a = null;
  if (Array.isArray(s)) { h = s[0]; a = s[1]; }
  else if (s && typeof s === "object") {
    if (s.home != null || s.away != null) { h = s.home; a = s.away; }
    else if (s.current) { h = s.current.home; a = s.current.away; }
    else if (s.home_score != null) { h = s.home_score; a = s.away_score; }
  }
  return { home: h == null ? null : h, away: a == null ? null : a };
}

// ---- api-sports fallback (API_FOOTBALL_KEY, server-side only). The build's
// fixture ids ARE api-sports ids, so when the primary live feed has no row
// for a match, its id is read straight from api-sports: one request per
// read, cached with the same TTLs as every other detail read, and a tight
// daily counter plus the provider's own remaining-quota header keep the
// fallback far inside the free plan for the day.
const AS_BASE = "https://v3.football.api-sports.io";
const AS_KEY = process.env.API_FOOTBALL_KEY;
const AS_DAILY_CAP = parseInt(process.env.LIVE_AS_CAP || "45", 10);
const AS_FLOOR = 15;                // stop when the provider reports fewer left

function asBudgetOK(rem) {
  if (mem.asDay !== utcDay()) { mem.asDay = utcDay(); mem.asUsed = 0; }
  if (mem.asUsed >= AS_DAILY_CAP) return false;
  if (typeof rem === "number" && rem < AS_FLOOR) return false;
  return true;
}

async function loadApiSports(id) {
  if (!AS_KEY || !/^\d{1,12}$/.test(String(id))) return null;
  const hit = mem.detail.get(String(id));
  if (hit && Date.now() - hit.at < hit.until) return { body: hit.body, cached: true };
  if (!asBudgetOK()) return null;
  try {
    const r = await fetch(AS_BASE + "/fixtures?id=" + encodeURIComponent(id), {
      headers: { "x-apisports-key": AS_KEY },
      signal: AbortSignal.timeout(FETCH_MS)
    });
    mem.asUsed++;
    const rem = parseInt(r.headers.get("x-ratelimit-requests-remaining") || "", 10);
    if (!isNaN(rem)) mem.asRem = rem;
    if (!r.ok) return null;
    const j = await r.json();
    const row = j && j.response && j.response[0];
    if (!row || !row.fixture) {
      const errs = j && j.errors ? JSON.stringify(j.errors) : (j ? Object.keys(j).join(",") : "empty body");
      mem.asErr = errs.slice(0, 300);
      return null;
    }
    const short = String((row.fixture.status && row.fixture.status.short) || "NS");
    const body = {
      ok: true,
      fixture: {
        id: row.fixture.id,
        timestamp: row.fixture.timestamp || null,
        date: row.fixture.date || null,
        status: { short, elapsed: (row.fixture.status && row.fixture.status.elapsed) || null }
      },
      league: { name: (row.league && row.league.name) || "", country: (row.league && row.league.country) || "" },
      teams: {
        home: { id: row.teams && row.teams.home && row.teams.home.id, name: row.teams && row.teams.home && row.teams.home.name, logo: fxLogo(row.teams && row.teams.home && row.teams.home.logo) },
        away: { id: row.teams && row.teams.away && row.teams.away.id, name: row.teams && row.teams.away && row.teams.away.name, logo: fxLogo(row.teams && row.teams.away && row.teams.away.logo) }
      },
      goals: { home: row.goals && row.goals.home != null ? row.goals.home : null, away: row.goals && row.goals.away != null ? row.goals.away : null },
      linescore: null,
      extras: { attendance: null, broadcast: null, round: (row.league && row.league.round) || null },
      events: [],
      eventsNote: "This match's live score comes from the fallback feed; minute-by-minute events are not available for it.",
      stats: [],
      statsNote: "Team statistics come from the primary live feed and are unavailable for this match.",
      generated: new Date().toISOString()
    };
    mem.detail.set(String(id), { at: Date.now(), until: detailTTL(short), body: body });
    return { body: body, cached: false };
  } catch (e) {
    return null;
  }
}

// ---- standings
async function leagueCode(leagueName) {
  if (!mem.leagues || Date.now() - mem.leagues.at > LEAGUES_TTL) {
    try {
      const j = await get("/leagues?sport=football");
      mem.leagues = { at: Date.now(), rows: (j && j.data) || [] };
    } catch (e) {
      if (!mem.leagues) mem.leagues = { at: Date.now() - LEAGUES_TTL + 3600000, rows: [] }; // retry in an hour
    }
  }
  const n = String(leagueName || "").toLowerCase();
  const hit = (mem.leagues.rows || []).find(function (l) {
    const ln = String(l.name || "").toLowerCase();
    return ln === n || (n.length >= 6 && (ln.indexOf(n) >= 0 || n.indexOf(ln) >= 0));
  });
  return hit ? hit.id : null;
}

async function loadStandings(leagueName, season) {
  const code = await leagueCode(leagueName) || (fb.matchLeagueCode(leagueName) || {}).code;
  if (!code) return { ok: false, error: "unsupported_league", note: "Standings for this league are not covered by the live provider yet." };
  const ck = code + "|" + (season || "");
  const hit = mem.standings.get(ck);
  if (hit && Date.now() - hit.at < STANDINGS_TTL) return hit.body;
  let q = "/standings?league=" + encodeURIComponent(code) + (season ? "&season=" + encodeURIComponent(season) : "");
  const j = await get(q);
  const norm = fb.normalizeStandings(j);
  if (!norm) {
    const body = { ok: false, error: "no_data", note: "No standings table is available for this league right now." };
    mem.standings.set(ck, { at: Date.now(), body: body });
    return body;
  }
  const body = { ok: true, code, standings: norm };
  mem.standings.set(ck, { at: Date.now(), body: body });
  return body;
}

// KickoffAPI's team-crest .webp route serves a generic placeholder for every
// team; the plain .png route still serves the real crest.
function fxLogo(u) {
  return String(u || "").replace(/^(https:\/\/images\.kickoffapi\.com\/images\/teams\/[^?#]+)\.webp(?:\?.*)?$/, "$1.png");
}

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  const q = req.query || {};
  const action = String(q.action || "");
  try {
    if (!KEY) {
      res.status(503).json({ ok: false, error: "nokey", note: "The live provider key is not configured." });
      return;
    }
    if (action === "match") {
      const u = await usage();
      if (!budgetOK() || !quotaFloorOK(u)) {
        res.status(503).json({ ok: false, error: "budget", note: "Live match details are paused for now to protect the free API quota. Scores on the list still update." });
        return;
      }
      const id = String(q.id || "").replace(/[^0-9a-zA-Z-]/g, "").slice(0, 64);
      if (!id) { res.status(400).json({ ok: false, error: "bad_id" }); return; }
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}/i.test(id) || /^[0-9a-f-]{20,}$/i.test(id);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(q.date || "")) ? q.date : utcDay();
      let pid = id;
      if (!isUuid) {
        // A build id (numeric): find the provider's own row for the same
        // fixture by team names, then read detail from the provider.
        await ensureRows(date);
        const home = String(q.home || ""), away = String(q.away || "");
        if (!home || !away) { res.status(400).json({ ok: false, error: "need_names", note: "Team names are needed to find this match in the live provider." }); return; }
        const found = findByName(date, home, away);
        if (!found) {
          const as = await loadApiSports(id);
          if (as && as.body && as.body.ok) {
            const sh = as.body.fixture.status.short;
            const sec = fb.LIVE_SHORTS.indexOf(sh) >= 0 ? 60 : 300;
            res.setHeader("Cache-Control", "s-maxage=" + sec + ", stale-while-revalidate=" + (sec * 2));
            res.status(200).json(as.body);
            return;
          }
          res.status(200).json({ ok: false, error: "not_found", note: "This match is outside the live provider's coverage, so events and statistics are unavailable." });
          return;
        }
        pid = found;
      }
      const d = await loadDetail(pid);
      const short = d.body.fixture.status.short;
      const sec = fb.LIVE_SHORTS.indexOf(short) >= 0 ? 60 : 300;
      res.setHeader("Cache-Control", "s-maxage=" + sec + ", stale-while-revalidate=" + (sec * 2));
      res.status(200).json(d.body);
      return;
    }
    if (action === "standings") {
      const league = String(q.league || "").slice(0, 80);
      if (!league) { res.status(400).json({ ok: false, error: "bad_league" }); return; }
      const season = String(q.season || "").replace(/[^0-9]/g, "").slice(0, 4);
      try {
        const s = await loadStandings(league, season || undefined);
        res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate=1200");
        res.status(s.ok ? 200 : 200).json(s);
      } catch (e) {
        res.status(200).json({ ok: false, error: "upstream", note: "Standings are temporarily unavailable." });
      }
      return;
    }
    if (action === "probe") {
      // TEMP diagnostic 2026-12-03: raw reads against the provider's two
      // match endpoints to see what the day and live filters return now.
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(q.date || "")) ? q.date : utcDay();
      const variants = [
        ["matches_day_pag", "/matches", { sport: "football", date, limit: 2 }],
        ["matches_day500", "/matches", { sport: "football", date, limit: 500 }],
        ["stored_day_pag", "/stored/matches", { sport: "football", date, limit: 2 }],
        ["matches_day_inprog", "/matches", { sport: "football", date, status: "in_progress", limit: 5 }],
        ["stored_day_inprog", "/stored/matches", { sport: "football", date, status: "in_progress", limit: 5 }],
        ["matches_epl_live", "/matches", { sport: "football", league: "epl", status: "live", limit: 2 }]
      ];
      const out = {};
      for (const v of variants) {
        try {
          const d = await bbs.raw(v[2], v[1]);
          const arr = (d && d.data) || [];
          out[v[0]] = { n: arr.length, pagination: d.pagination || null,
            statuses: arr.map(function (x) { return x && x.status; }).slice(0, 6),
            sample: (arr[0] ? { league: arr[0].league, home: arr[0].home && arr[0].home.name, away: arr[0].away && arr[0].away.name, kickoff: arr[0].kickoff_utc, status: arr[0].status, keys: Object.keys(arr[0] || {}) } : null) };
        } catch (e) {
          out[v[0]] = { error: String(e && e.message || e) };
        }
      }
      res.setHeader("Cache-Control", "no-store");
      res.status(200).json({ ok: true, date, out });
      return;
    }
    if (action === "diag") {
      const u = await usage();
      res.setHeader("Cache-Control", "no-store");
      res.status(200).json({
        ok: true,
        day: mem.day, usedToday: mem.used, cap: DAILY_CAP,
        provider: u ? { plan: u.plan, used_today: u.used_today, remaining_today: u.remaining_today, per_minute: u.limits && u.limits.per_minute } : null,
        detailCache: mem.detail.size, standingsCache: mem.standings.size, resolveCache: mem.resolve.size,
        snapshot: { date: mem.rows.date, rows: mem.rows.list.length, ts: mem.rows.ts },
        bbs: bbs.diag(),
        apisports: { used: mem.asUsed || 0, cap: AS_DAILY_CAP, remaining_reported: mem.asRem == null ? null : mem.asRem, last_error: mem.asErr || null }
      });
      return;
    }
    res.status(404).json({ ok: false, error: "unknown_action" });
  } catch (e) {
    res.status(e.status === 429 ? 429 : 200).json({ ok: false, error: e.status === 429 ? "rate_limited" : "upstream", note: "The live provider did not answer just now. Try again in a moment." });
  }
};
