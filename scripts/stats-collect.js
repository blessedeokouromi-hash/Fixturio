// Stage-5 groundwork for corners/cards markets: collects per-match statistics
// (corners, cards, shots, possession) for finished football matches from
// api-sports and stores them in data/store-stats.json so a later stage can
// fit corners/cards models on REAL data. One API call per fixture, 7-second
// pacing, capped per run so the free plan's daily quota stays safe. A stat is
// written only when the provider returned it; nothing is invented.
const fs = require("fs");
const KEY = process.env.API_FOOTBALL_KEY;
if (!KEY) { console.error("API_FOOTBALL_KEY not set"); process.exit(0); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CAP = Number(process.env.STATS_DAILY || 25);
const FILE = "data/store-stats.json";
async function api(path) {
  const r = await fetch("https://v3.football.api-sports.io" + path, { headers: { "x-apisports-key": KEY } });
  const d = await r.json();
  await sleep(7000);
  return d;
}
function num(v) { const n = parseInt(String(v).replace(/[^0-9]/g, ""), 10); return isNaN(n) ? null : n; }
function pick(stats, names) {
  const row = stats.find((x) => names.some((n) => String(x.type || "").toLowerCase().indexOf(n) >= 0));
  return row ? num(row.value) : null;
}
(async () => {
  let store = {};
  try { store = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) { store = {}; }
  let resp;
  try { resp = JSON.parse(fs.readFileSync("data/d-1.json", "utf8")); } catch (e) { console.log("d-1.json unreadable"); process.exit(0); }
  const rows = (resp.response || []).filter((f) => f.fixture && f.fixture.status && f.fixture.status.short === "FT" && f.league);
  // engine-relevant matches first: teams seen in the prediction store's recent days
  let engineTeams = new Set();
  try {
    const td = JSON.parse(fs.readFileSync("teamdata.json", "utf8"));
    const days = Object.keys(td.days || {}).sort().slice(-14);
    for (const d of days) for (const r of td.days[d]) { engineTeams.add(String(r[1]).toLowerCase()); engineTeams.add(String(r[2]).toLowerCase()); }
  } catch (e) {}
  const isEngine = (f) => engineTeams.size && engineTeams.has(String((f.teams && f.teams.home && f.teams.home.name) || "").toLowerCase()) && engineTeams.has(String((f.teams && f.teams.away && f.teams.away.name) || "").toLowerCase());
  // Corner Kick AI predictions still awaiting their actual results are graded
  // from this store, so bank those matches before anything else.
  let pending = new Set();
  try {
    const cp = JSON.parse(fs.readFileSync("data/corner_predictions.json", "utf8"));
    const recs = (cp && cp.records) || {};
    const yd = (resp.date || new Date(Date.now() - 86400000).toISOString()).slice(0, 10);
    for (const r of recs[yd] || []) if (r && r.id) pending.add(String(r.id));
  } catch (e) {}
  const isPend = (f) => pending.size && pending.has(String(f.fixture.id));
  rows.sort((a, b) => (isPend(b) ? 2 : isEngine(b) ? 1 : 0) - (isPend(a) ? 2 : isEngine(a) ? 1 : 0));
  let calls = 0, got = 0;
  for (const f of rows) {
    if (calls >= CAP) { console.log("call cap " + CAP + " reached"); break; }
    const fid = f.fixture.id;
    if (store[fid]) continue;
    const d = await api("/fixtures/statistics?fixture=" + fid);
    calls++;
    if (d.errors && Object.keys(d.errors).length) {
      console.log("skip " + fid + ": " + JSON.stringify(d.errors).slice(0, 100));
      if (JSON.stringify(d.errors).indexOf("rate") >= 0) break;
      continue;
    }
    const teams = d.response || [];
    if (teams.length !== 2) continue;
    const H = teams[0].statistics || [], A = teams[1].statistics || [];
    const ex = (s) => ({
      corners: pick(s, ["corner"]),
      yellow: pick(s, ["yellow card"]),
      red: pick(s, ["red card"]),
      shots: pick(s, ["total shots"]),
      shots_on: pick(s, ["shots on goal", "on goal"]),
      possession: pick(s, ["possession"])
    });
    const h = ex(H), a = ex(A);
    if (h.corners == null && a.corners == null && h.yellow == null && a.yellow == null) continue;
    store[fid] = {
      date: (f.fixture && f.fixture.date) || "",
      league: ((f.league || {}).name || "") + " / " + ((f.league || {}).country || ""),
      home: (f.teams && f.teams.home && f.teams.home.name) || "",
      away: (f.teams && f.teams.away && f.teams.away.name) || "",
      corners_h: h.corners, corners_a: a.corners,
      yellow_h: h.yellow, yellow_a: a.yellow, red_h: h.red, red_a: a.red,
      shots_h: h.shots, shots_a: a.shots, shots_on_h: h.shots_on, shots_on_a: a.shots_on,
      poss_h: h.possession, poss_a: a.possession,
      t: new Date().toISOString()
    };
    got++;
  }
  fs.writeFileSync(FILE, JSON.stringify(store, null, 1));
  console.log("stats: collected " + got + ", api calls " + calls + ", store total " + Object.keys(store).length);
})();
