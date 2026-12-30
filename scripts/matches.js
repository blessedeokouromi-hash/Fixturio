// Saves trimmed fixture lists for the given day offsets, e.g. node scripts/matches.js -1,0,1
// Wider offsets (+-2..+-7) come from the fallback provider (BigBalls), which takes any
// date; the plan provider (api-sports free) only serves yesterday/today/tomorrow.
// Every day file written here is also archived by date under data/archive/ so past
// days keep existing as the window rolls forward. Archive files older than 10 days
// are pruned.
const fs = require("fs");
const KEY = process.env.API_FOOTBALL_KEY;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(path) {
  const r = await fetch("https://v3.football.api-sports.io" + path,
    { headers: { "x-apisports-key": KEY } });
  const d = await r.json();
  await sleep(7000);
  return d;
}

(async () => {
  const offs = String(process.argv[2] || "0").split(",")
    .map(x => parseInt(x, 10)).filter(x => !isNaN(x));
  fs.mkdirSync("data", { recursive: true });
  fs.mkdirSync("data/archive", { recursive: true });
  let bbs = null;
  try { bbs = require("../lib/bbs"); } catch (e) { console.log("bbs unavailable: " + e.message); }
  let wrote = 0;
  for (const o of offs) {
    const date = new Date(Date.now() + o * 864e5).toISOString().slice(0, 10);
    let response = null, src = "apisports";
    const archPath = "data/archive/" + date + ".json";
    // A past day's archive saved at midnight holds no final scores. Prefer a
    // fresh fetch for such days so results, grading and past-day pages stay
    // real; keep the archive whenever it already carries finished matches or
    // when the fallback provider cannot provide a full list.
    let arch = null;
    try { if (fs.existsSync(archPath)) arch = JSON.parse(fs.readFileSync(archPath, "utf8")); } catch (e) {}
    const FIN = ["FT", "AET", "PEN"];
    const archOk = arch && arch.date === date && arch.response && arch.response.length &&
      (o > 0 || arch.response.some(m => m && m.fixture && m.fixture.status && FIN.indexOf(m.fixture.status.short) >= 0));
    // Also refetch a past day whose archive carries no finished scores
    // (an outage gap): one api-sports call heals the archive, after which
    // archOk turns true and the extra call stops.
    if ((Math.abs(o) <= 1 || (o < 0 && !archOk)) && KEY) {
      const d = await api("/fixtures?date=" + date);
      if (d.errors && Object.keys(d.errors).length) {
        console.log("Skipped " + date + " (api-sports): " + JSON.stringify(d.errors));
      } else {
        src = "apisports";
        response = (d.response || []).map(m => ({
          fixture: {
            id: m.fixture.id, timestamp: m.fixture.timestamp, date: m.fixture.date,
            status: { short: m.fixture.status.short, elapsed: m.fixture.status.elapsed }
          },
          league: { id: m.league.id, name: m.league.name, country: m.league.country, logo: m.league.logo },
          teams: {
            home: { id: m.teams.home.id, name: m.teams.home.name, logo: m.teams.home.logo },
            away: { id: m.teams.away.id, name: m.teams.away.name, logo: m.teams.away.logo }
          },
          goals: m.goals,
          score: m.score ? { fulltime: m.score.fulltime, halftime: m.score.halftime } : undefined
        }));
      }
    }
    // A past day we already archived keeps its full data: the fallback
    // provider only carries a sliver of finished matches, so archived full
    // rows always win over a fresh thin fetch.
    if ((!response || !response.length) && archOk && o !== 0) {
      response = arch.response; src = arch.src || "archive";
    }
    if ((!response || !response.length) && o !== 0 && bbs) {
      await sleep(1200);
      try {
        const rows = await bbs.fullFetch(date);
        // Only keep a fallback day when it is a real list: the fallback
        // provider carries slivers (a handful of matches) for days outside
        // today, and a 3-match "day" reads as broken. Below the threshold the
        // day stays unsaved and the page shows its honest empty state.
        const minRows = o < 0 ? 8 : 25; // past days: even a short finished list beats nothing for grading
        if (rows && rows.length >= minRows) { response = rows; src = "bigballs"; }
        else console.log("Skipped " + date + " (bigballs): only " + ((rows && rows.length) || 0) + " rows");
      } catch (e) { console.log("Skipped " + date + " (bigballs): " + (e && e.message || e)); }
    }
    if ((!response || !response.length) && arch && arch.date === date && arch.response && arch.response.length && o !== 0) {
      response = arch.response; src = arch.src || "archive";
    }
    if (!response || !response.length) continue;
    fs.writeFileSync("data/d" + o + ".json", JSON.stringify({
      date, generated: new Date().toISOString(), src, response
    }));
    try { fs.writeFileSync("data/archive/" + date + ".json", fs.readFileSync("data/d" + o + ".json")); } catch (e) {}
    wrote++;
    console.log("Saved " + date + " (" + response.length + " matches, " + src + ")");
  }
  // Prune archive files older than 10 days.
  try {
    const cutoff = new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10);
    for (const f of fs.readdirSync("data/archive")) {
      const d = f.replace(/\.json$/, "");
      if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < cutoff) { fs.unlinkSync("data/archive/" + f); console.log("Pruned archive " + f); }
    }
  } catch (e) {}
  console.log("Saved " + wrote + " day file(s)");
})();
