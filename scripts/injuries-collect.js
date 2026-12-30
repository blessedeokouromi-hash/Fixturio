// Player availability (injuries and suspensions) collector for Fixturio.
// Reads api-sports /injuries for today and tomorrow and writes
// data/injuries.json. The API_FOOTBALL_KEY is currently suspended, so this
// script is wired into the nightly build NOW and stays dormant: with the
// key absent, refused, or rate-limited it writes an honest
// { available: false, ... } marker and exits clean, and the moment the key
// serves again the same step starts banking real availability data with no
// further changes. Nothing is invented; what the provider does not say is
// stored as missing.
const fs = require("fs");
const KEY = process.env.API_FOOTBALL_KEY;
const FILE = "data/injuries.json";
function honest(available, note) {
  fs.writeFileSync(FILE, JSON.stringify({ available, generated: new Date().toISOString(), note: note || null, byDate: available ? undefined : {} }));
}
(async () => {
  if (!KEY) { console.log("injuries: dormant (no API key)"); honest(false, "api key unavailable"); return; }
  const get = async (date) => {
    const r = await fetch("https://v3.football.api-sports.io/injuries?date=" + date, { headers: { "x-apisports-key": KEY }, signal: AbortSignal.timeout(15000) });
    const d = await r.json();
    if (d.errors && Object.keys(d.errors).length) throw new Error(JSON.stringify(d.errors).slice(0, 200));
    return d.response || [];
  };
  const today = new Date().toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const byDate = {};
  try {
    byDate[today] = await get(today);
    byDate[tomorrow] = await get(tomorrow);
  } catch (e) {
    console.log("injuries: dormant (" + e.message + ")");
    honest(false, e.message);
    return;
  }
  // Keep exactly what the provider returned, keyed for cheap lookup.
  const rows = {};
  for (const [d, list] of Object.entries(byDate)) {
    rows[d] = (list || []).map((x) => ({
      date: (x.fixture && x.fixture.date) || d,
      league: (x.league && x.league.name) || "",
      team: (x.team && x.team.name) || "",
      player: (x.player && x.player.name) || "",
      type: (x.player && x.player.type) || "",
      reason: (x.player && x.player.reason) || ""
    }));
  }
  fs.writeFileSync(FILE, JSON.stringify({ available: true, generated: new Date().toISOString(), byDate: rows }));
  const n = Object.values(rows).reduce((a, b) => a + b.length, 0);
  console.log("injuries: banked " + n + " availability entries across today and tomorrow");
})();
