// One-off: bind every LLIE registry competition to verified KickoffAPI league ids.
// Method: the registry's kickoff_slugs are the rolling store's own slugs, so for
// the probe dates we take each stored fixture for a slug (same home/away pair)
// and read the league id the live kickoff feed carries for that exact pair; the
// league with the most votes wins. Prints RESULT_JSON line.
const fs = require("fs"), https = require("https");
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const DATES = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
function get(path) {
  return new Promise((res, rej) => {
    https.get({ host: "api.kickoffapi.com", path: "/api/v2" + path, headers: { "x-api-key": process.env.KICKOFF_KEY } }, r => {
      let b = ""; r.on("data", d => b += d); r.on("end", () => { try { res(JSON.parse(b)); } catch (e) { rej(new Error("bad json " + b.slice(0, 80))); } });
    }).on("error", rej);
  });
}
(async () => {
  const reg = JSON.parse(fs.readFileSync("data/llie-competitions.json", "utf8"));
  const comps = reg.competitions || reg.comps || [];
  const td = JSON.parse(fs.readFileSync("teamdata.json", "utf8"));
  const feed = {};
  for (const date of DATES) {
    try {
      const j = await get("/fixtures?date=" + date + "&limit=500");
      // kickoff v2 envelopes the day in `data`; items carry home/away directly
      const items = j.data || j.response || j.fixtures || j.matches || [];
      const idx = {};
      for (const it of items) {
        const L = it.league || it.competition || {};
        const th = it.home || (it.teams && it.teams.home) || it.home_team || it.homeTeam || {};
        const ta = it.away || (it.teams && it.teams.away) || it.away_team || it.awayTeam || {};
        const h = th.name || th.fullname || th.title || "", a = ta.name || ta.fullname || ta.title || "";
        if (!h || !a || !L.id) continue;
        const key = norm(h) + "|" + norm(a);
        (idx[key] = idx[key] || []).push({ id: L.id, name: L.name || "", country: L.country || (it.country && it.country.name) || "" });
      }
      feed[date] = idx;
    } catch (e) { feed[date] = null; console.log("FETCH_FAIL " + date + " " + e.message); }
  }
  const out = {};
  for (const c of comps) {
    out[c.id] = {};
    const seeds = new Set((c.seed_clubs || []).map(norm));
    for (const s of (c.kickoff_slugs || [])) {
      const votes = {};
      let rows = 0;
      for (const date of DATES) {
        const idx = feed[date];
        if (!idx) continue;
        for (const m of ((td.days || {})[date] || [])) {
          if (m[0] !== s) continue;
          if (seeds.size && (!seeds.has(norm(m[1])) || !seeds.has(norm(m[2])))) continue;
          rows++;
          const hit = idx[norm(m[1]) + "|" + norm(m[2])];
          if (hit) for (const h of hit) {
            const k = h.id + " " + h.name;
            const v = votes[k] || (votes[k] = { id: h.id, name: h.name, country: h.country, votes: 0 });
            v.votes++;
          }
        }
      }
      const arr = Object.values(votes).sort((x, y) => y.votes - x.votes);
      out[c.id][s] = rows === 0 ? "NO_STORE_ROWS_ON_PROBE_DATES" : (arr.length ? arr.slice(0, 4) : "UNMATCHED_IN_DAILY_FIXTURES");
    }
    /* Fallback binding by the feed's own league name + country, for registry
       comps the rolling store never captured (no stored rows to vote from).
       Only league-name ids are collected, not team names, so the vote counts
       how often the feed lists that league, never which clubs play. */
    const noRows = Object.values(out[c.id]).every((v) => v === "NO_STORE_ROWS_ON_PROBE_DATES");
    if (noRows) {
      const want = norm(c.name);
      const wantCo = norm(c.country);
      const votes2 = {};
      let seen = 0;
      for (const date of DATES) {
        const idx = feed[date];
        if (!idx) continue;
        for (const key of Object.keys(idx)) {
          for (const h of idx[key]) {
            const hn = norm(h.name), hc = norm(h.country);
            if (hn !== want || (wantCo && hc && hc !== wantCo)) continue;
            seen++;
            const k = h.id + " " + h.name;
            const v = votes2[k] || (votes2[k] = { id: h.id, name: h.name, country: h.country, votes: 0 });
            v.votes++;
          }
        }
      }
      const arr2 = Object.values(votes2).sort((x, y) => y.votes - x.votes);
      if (seen > 0) out[c.id]["_feed_league_name"] = { fixtures_seen: seen, candidates: arr2.slice(0, 4) };
    }
  }
  console.log("RESULT_JSON " + JSON.stringify(out));
})();
