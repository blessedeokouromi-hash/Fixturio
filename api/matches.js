module.exports = async (req, res) => {
  try {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    let date = String(req.query.date || today);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) date = today;
    let diff = Math.round((new Date(date) - new Date(today)) / 864e5);
    if (Math.abs(diff) > 1) { diff = 0; date = today; }
    const base = "https://" + req.headers.host;

    // League badges: build rows carry team crests but no league logo, and
    // KickoffAPI serves one per league id. Inject it for any row missing it
    // so league headers and match panels render a badge. Broken links are
    // hidden client-side, so a league without an image just shows no badge.
    function addLeagueLogos(j) {
      if (j && Array.isArray(j.response)) j.response.forEach(function (m) {
        const lg = m.league || {};
        if (!lg.logo && typeof lg.id === "string" && lg.id.indexOf("lg_") === 0) {
          lg.logo = "https://images.kickoffapi.com/images/leagues/" + lg.id + ".webp?format=webp";
        }
      });
      return j;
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
        snap = await ko.snapshot(date, base0 ? base0.response : null);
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
      if (req.query.debug === "1" && snap && diag) snap._diag = { ko: d, active: diag() };
      // TEMP probe: read the fallback provider directly through this function
      // (its key stays server-side) to find a full-day status read. Remove.
      if (req.query.bbsprobe && snap) {
        try {
          const bbs = require("../lib/bbs");
          const ep = req.query.bbsprobe === "stored" ? "/stored/matches" : "/matches";
          const params = { sport: "football", date, limit: parseInt(req.query.limit, 10) || 200, offset: 0 };
          if (req.query.status) params.status = req.query.status;
          const dd = await bbs.raw(params, ep);
          const rows = (dd.data || []);
          const counts = {};
          for (const m of rows) { const k = m.status || "?"; counts[k] = (counts[k] || 0) + 1; }
          snap._bbsprobe = { ep, n: rows.length, counts, meta: dd.meta || null,
            sample: rows.slice(0, 8).map(m => (m.status || "?") + " | " + (m.home && m.home.name) + " v " + (m.away && m.away.name)) };
        } catch (e) { snap._bbsprobe = { err: String(e && e.message || e) }; }
      }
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
      (diff === -1 ? await fromFile(0, 0) : null);
    if (saved) {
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
