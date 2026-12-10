// Fills missing half-time scores in teamdata.json from api-sports finished
// fixtures. Oldest incomplete day first, one API call per day, capped per run
// so the free plan's daily quota stays safe. A half-time score is written only
// when the provider's full-time score matches the stored row exactly.
const fs = require("fs");
const KEY = process.env.API_FOOTBALL_KEY;
if (!KEY) { console.error("API_FOOTBALL_KEY not set"); process.exit(0); }
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function api(path) {
  const r = await fetch("https://v3.football.api-sports.io" + path,
    { headers: { "x-apisports-key": KEY } });
  const d = await r.json();
  await sleep(7000);
  return d;
}
function normName(s) { let t = String(s || ""); try { t = t.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); } catch (e) {} return t.toLowerCase().replace(/[^a-z]/g, ""); }
(async () => {
  const db = JSON.parse(fs.readFileSync("teamdata.json", "utf8"));
  const days = Object.keys(db.days).sort();
  let filled = 0, calls = 0;
  for (const d of days) {
    const rows = db.days[d] || [];
    if (!rows.length) continue;
    if (rows.every(r => r[5] != null && r[6] != null)) continue;
    if (calls >= 8) { console.log("call cap reached at " + d); break; }
    const res = await api("/fixtures?date=" + d + "&status=FT");
    calls++;
    if (res.errors && Object.keys(res.errors).length) {
      console.log("skip " + d + ": " + JSON.stringify(res.errors));
      if (JSON.stringify(res.errors).indexOf("rate") >= 0) break;
      continue;
    }
    const by = {};
    (res.response || []).forEach(f => {
      if (!f || !f.score || !f.score.fulltime) return;
      const ht = f.score.halftime;
      if (!ht || ht.home == null || ht.away == null) return;
      const k = [normName(f.league && f.league.name), normName(f.teams && f.teams.home && f.teams.home.name), normName(f.teams && f.teams.away && f.teams.away.name)].join("|");
      by[k] = [ht.home, ht.away, f.score.fulltime.home, f.score.fulltime.away];
    });
    let dF = 0;
    rows.forEach(r => {
      if (r[5] != null && r[6] != null) return;
      const k = [normName(r[0]), normName(r[1]), normName(r[2])].join("|");
      const hit = by[k];
      if (hit && hit[2] === r[3] && hit[3] === r[4]) { if (r.length === 5) r.push(hit[0], hit[1]); else { r[5] = hit[0]; r[6] = hit[1]; } filled++; dF++; }
    });
    console.log(d + ": " + dF + " filled (total " + filled + ")");
    if (dF === 0 && calls >= 3) { console.log("no fills in 3 calls; stopping to protect quota"); break; }
  }
  fs.writeFileSync("teamdata.json", JSON.stringify(db));
  console.log("DONE: filled " + filled + " half-time scores, " + calls + " API calls");
})();
