// Per-instance state for the status rescue (see the comment where it
// runs): timestamps and next-allowed gaps per date. A cold start simply
// costs one extra refresh.
const RESCUE = module.exports._rescue || (module.exports._rescue = { map: {} });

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

module.exports = async (req, res) => {
  try {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    let date = String(req.query.date || today);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = today;
    let diff = Math.round((new Date(date) - new Date(today)) / 864e5);
    if (Math.abs(diff) > 7) { diff = 0; date = today; }
    const base = "https://" + req.headers.host;

    // League badges: build rows carry team crests but no league logo, and
    // KickoffAPI serves one per league id. Inject it for any row missing it
    // so league headers and match panels render a badge. Broken links are
    // hidden client-side, so a league without an image just shows no badge.
    function addLeagueLogos(j) {
      if (j && Array.isArray(j.response)) j.response.forEach(function (m) {
        const lg = m.league || {};
        if (!lg.country && lg.name) {
          const lc = leagueCountry(lg.name);
          if (lc) lg.country = lc;
        }
        if (!lg.logo && typeof lg.id === "string" && lg.id.indexOf("lg_") === 0) {
          lg.logo = "https://images.kickoffapi.com/images/leagues/" + lg.id + ".webp?format=webp";
        }
        // Team crest rescue: KickoffAPI's .webp team-crest route currently
        // returns one generic placeholder for every team, while the plain
        // .png route still serves the real crest. Rewriting here also heals
        // data saved before the fix, so today's stored files render real
        // crests without waiting for a rebuild.
        const t = m.teams || {};
        if (t.home && t.home.logo) t.home.logo = String(t.home.logo).replace(/^(https:\/\/images\.kickoffapi\.com\/images\/teams\/[^?#]+)\.webp(?:\?.*)?$/, "$1.png");
        if (t.away && t.away.logo) t.away.logo = String(t.away.logo).replace(/^(https:\/\/images\.kickoffapi\.com\/images\/teams\/[^?#]+)\.webp(?:\?.*)?$/, "$1.png");
      });
      return j;
    }

    // STATUS RESCUE: the free live providers cannot refresh the whole day
    // all day (the primary has 100 calls and paces itself; the fallback only
    // sees matches in play). Without this, matches that finished hours ago
    // would sit as "not started" until the next build. The build's own
    // provider can confirm every match on a date in ONE call, so use it
    // sparingly: only when matches are provably stuck (kickoff 2.5h past and
    // still "not started"), at most once per 10 minutes per instance, with
    // the gap stretched against that provider's own daily quota, and never
    // when its quota is nearly gone. It only ever applies statuses and
    // scores that the provider itself reports.
    async function rescueStatuses(list) {
      const st = RESCUE.map[date] || (RESCUE.map[date] = { ts: 0, next: 600000 });
      const now2 = Date.now();
      const stuck = list.some(m => {
        const f = m && m.fixture; if (!f) return false;
        if ((f.status && f.status.short) !== "NS") return false;
        const k = (f.timestamp || 0) * 1000;
        return k > 0 && k < now2 - 2.5 * 3600000;
      });
      if (!process.env.API_FOOTBALL_KEY) return { skipped: "no-key" };
      if (!stuck) return { skipped: "nothing-stuck", stuckCount: 0 };
      if (now2 - st.ts < st.next) return { skipped: "paced", inMs: st.next - (now2 - st.ts) };
      const r2 = await fetch("https://v3.football.api-sports.io/fixtures?date=" + date,
        { headers: { "x-apisports-key": process.env.API_FOOTBALL_KEY }, signal: AbortSignal.timeout(9000) });
      const remain = parseInt(r2.headers.get("x-ratelimit-requests-remaining"), 10);
      const d2 = await r2.json();
      st.ts = now2;
      if (!(d2 && d2.response && !(d2.errors && Object.keys(d2.errors).length))) return { applied: 0, err: "refresh failed", detail: JSON.stringify((d2 && d2.errors) || null).slice(0, 200) };
      const byId = new Map(list.map((m, i) => [m && m.fixture && m.fixture.id, i]));
      let applied = 0;
      for (const m of d2.response) {
        const i = byId.get(m.fixture && m.fixture.id);
        if (i == null) continue;
        const t = list[i];
        const ns = { short: m.fixture.status.short, elapsed: m.fixture.status.elapsed };
        const gh = m.goals ? m.goals.home : null, ga = m.goals ? m.goals.away : null;
        if (t.fixture.status.short !== ns.short || t.goals.home !== gh || t.goals.away !== ga) {
          t.fixture.status = ns; t.goals = { home: gh, away: ga }; applied++;
        }
      }
      if (!isNaN(remain)) {
        if (remain <= 5) st.next = 6 * 3600000;
        else {
          const reset = new Date(); reset.setUTCHours(24, 0, 0, 0);
          st.next = Math.max(120000, Math.min(30 * 60000, (reset.getTime() - st.ts) / remain));
        }
      }
      return { applied, remaining: isNaN(remain) ? null : remain };
    }

    // TODAY'S LIVE LAYER: the day comes from KickoffAPI (lib/ko.js), paced
    // inside it: one full-day call at most every 10 minutes (the live rule)
    // and live-only top-ups at most every 2 minutes between those, always
    // only while something could be playing or a visitor asked. Its free
    // plan allows 100 calls a day; the adapter reads the plan's daily
    // remaining header and stops for the day when 10 calls are kept in
    // reserve. BigBalls (lib/bbs.js) stays as the free fallback: when the
    // primary has no key, errors, or never completed a call, the fallback
    // overlays instead of serving the build's stale rows as "not started".
    // The CDN cache mirrors the cadence: 60s while a match is live, 5
    // minutes otherwise.
    if (diff === 0) {
      let snap = null, shorts = null, diag = null;
      const base0 = await fromFile(0);
      try {
        const ko = require("../lib/ko");
        snap = await ko.snapshot(date, base0 ? base0.response : null, base0 && base0.generated);
        shorts = ko.LIVE_SHORTS; diag = ko.diag;
      } catch (e) {}
      const d = diag ? diag() : null;
      // The fallback fires only when the primary never produced usable data
      // (no key, first fetch failed or paused by its daily limit): an empty
      // live list from a provider that answered is a valid fresh answer.
      const koDead = !snap || !snap.response || !snap.response.length || (d && !d.last);
      if (koDead) {
        try {
          const bbs = require("../lib/bbs");
          const alt = await bbs.snapshot(date, base0 ? base0.response : null);
          const altLive = (alt.response || []).some(m => m && m.fixture && bbs.LIVE_SHORTS.has(m.fixture.status.short));
          if (altLive || !snap || !snap.response || !snap.response.length) {
            snap = alt; shorts = bbs.LIVE_SHORTS; diag = bbs.diag;
          }
        } catch (e) {}
      }
      let rescueNote = null;
      if (snap && snap.response && snap.response.length) {
        try { rescueNote = await rescueStatuses(snap.response); } catch (e) { rescueNote = { err: String(e && e.message || e) }; }
      }
      if (req.query.debug === "1" && snap && diag) snap._diag = { ko: d, active: diag(), rescue: rescueNote };
      if (snap && snap.response && snap.response.length) {
        const anyLive = snap.response.some(x => x.fixture && shorts.has(x.fixture.status.short));
        const sec = anyLive ? 60 : 300;
        res.setHeader("Cache-Control", "s-maxage=" + sec + ", stale-while-revalidate=" + (sec * 2));
        return res.status(200).json(addLeagueLogos(snap));
      }
    }

    async function fromFile(fileIdx, maxAgeMin) {
      try {
        const r = await fetch(base + "/data/d" + fileIdx + ".json");
        if (!r.ok) return null;
        const d = await r.json();
        if (!d || !d.response || !d.response.length) return null;
        if (d.date && d.date !== date) return null;
        if (maxAgeMin && d.generated) {
          const age = (now - new Date(d.generated)) / 60000;
          if (age > maxAgeMin) return null;
        }
        return d;
      } catch (e) { return null; }
    }

    // Date-keyed archive files (data/archive/YYYY-MM-DD.json) keep past days
    // readable as the rolling week window moves forward.
    async function fromArchive(iso) {
      try {
        const r = await fetch(base + "/data/archive/" + iso + ".json");
        if (!r.ok) return null;
        const d = await r.json();
        if (!d || !d.response || !d.response.length) return null;
        if (d.date && d.date !== date) return null;
        return d;
      } catch (e) { return null; }
    }

    // Matches are served from the files the daily and live-refresh jobs keep
    // fresh, so any number of visitors costs the football API nothing. The
    // live API is only touched when no saved file carries the requested date
    // (a failed build), never just because a file is a few hours old.
    // A neighbouring day's file that carries the requested date (the gap
    // between midnight and the daily build, or the reverse) is served before
    // the live API is touched, so this still costs the API nothing.
    const saved =
      (await fromFile(diff)) ||
      (diff === 0 ? await fromFile(1, 0) : null) ||
      (diff === -1 ? await fromFile(0, 0) : null) ||
      (diff !== 0 ? await fromArchive(date) : null);
    // Every day except today is file-served only (the rolling week window): the
    // saved list is the answer, and a missing or stale file returns an empty
    // list rather than spending the football API on a visitor's request.
    if (diff !== 0) {
      res.setHeader("Cache-Control", "s-maxage=600, stale-while-revalidate=1200");
      return res.status(200).json(saved || { date: date, generated: now.toISOString(), response: [] });
    }
    if (saved) {
      if (diff === 0 || diff === -1) {
        try { await rescueStatuses(saved.response || []); } catch (e) {}
      }
      res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
      return res.status(200).json(addLeagueLogos(saved));
    }

    let live = null;
    try {
      const r2 = await fetch("https://v3.football.api-sports.io/fixtures?date=" + date,
        { headers: { "x-apisports-key": process.env.API_FOOTBALL_KEY } });
      const d = await r2.json();
      if (d && d.response && !(d.errors && Object.keys(d.errors).length)) live = d;
    } catch (e) {}

    if (live) {
      const response = live.response.map(m => ({
        fixture: {
          id: m.fixture.id, timestamp: m.fixture.timestamp, date: m.fixture.date,
          status: { short: m.fixture.status.short, elapsed: m.fixture.status.elapsed }
        },
        league: { id: m.league.id, name: m.league.name, country: m.league.country, logo: m.league.logo },
        teams: {
          home: { id: m.teams.home.id, name: m.teams.home.name, logo: m.teams.home.logo },
          away: { id: m.teams.away.id, name: m.teams.away.name, logo: m.teams.away.logo }
        },
        goals: m.goals
      }));
      const hr = now.getUTCHours();
      const sec = diff === 0 ? ((hr >= 11 || hr < 3) ? 1500 : 3600) : 21600;
      res.setHeader("Cache-Control", "s-maxage=" + sec + ", stale-while-revalidate=120");
      return res.status(200).json({ date, generated: now.toISOString(), response });
    }

    const older = await fromFile(0);
    res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=300");
    if (older) return res.status(200).json(addLeagueLogos(older));
    return res.status(200).json({ response: [], errors: { data: "Match data is temporarily unavailable" } });
  } catch (e) {
    res.status(500).json({ error: "load failed" });
  }
};
