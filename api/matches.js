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

    // TODAY'S LIVE LAYER: the day comes from the live provider, paced inside
    // lib/lfa.js: one credit-metered call returns the whole day WITH live
    // status and scores, at most once every 10 minutes (the live rule), and
    // zero calls when nothing is playing or nobody is visiting. BigBalls
    // stays as the free fallback if the live provider is unavailable. The
    // CDN cache mirrors the cadence: 60s while a match is live, 5 minutes
    // otherwise.
    if (diff === 0) {
      let snap = null, shorts = null, diag = null;
      try {
        const lfa = require("../lib/lfa");
        const base0 = await fromFile(0);
        snap = await lfa.snapshot(date, base0 ? base0.response : null);
        shorts = lfa.LIVE_SHORTS; diag = lfa.diag;
      } catch (e) {}
      // When the primary live layer failed (provider error, or its live call
      // never ran), overlay the fallback provider instead of serving the
      // build's stale rows as "not started". The fallback paces itself, so
      // this stays cheap even under load.
      if (diag) {
        const d = diag();
        const failed = d && (d.lastErr || d.lastFetch == null);
        if (failed) {
          try {
            const bbs = require("../lib/bbs");
            const base1 = await fromFile(0);
            const alt = await bbs.snapshot(date, base1 ? base1.response : null);
            const altLive = (alt.response || []).some(m => m && m.fixture && bbs.LIVE_SHORTS.has(m.fixture.status.short));
            if (altLive || !snap || !snap.response || !snap.response.length) {
              snap = alt; shorts = bbs.LIVE_SHORTS; diag = bbs.diag;
            }
          } catch (e) {}
        }
      }
      if (!snap || !snap.response || !snap.response.length) {
        try {
          const bbs = require("../lib/bbs");
          const base1 = await fromFile(0);
          snap = await bbs.snapshot(date, base1 ? base1.response : null);
          shorts = bbs.LIVE_SHORTS; diag = bbs.diag;
        } catch (e) {}
      }
      if (req.query.debug === "1" && snap && diag) snap._diag = diag();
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
