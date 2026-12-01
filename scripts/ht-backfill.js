// Fills missing half-time scores in teamdata.json from KickoffAPI finished
// fixtures. Idempotent: a day whose rows all carry half-time scores is skipped,
// so once history is filled this step costs zero API calls. The key is read
// from the KICKOFF_KEY environment variable and never written to the repo.
const fs = require("fs");
const KEY = process.env.KICKOFF_KEY;
if (!KEY) { console.error("KICKOFF_KEY not set"); process.exit(0); }
const iso = ms => new Date(ms).toISOString().slice(0, 10);
function normName(s) {
  let t = String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return t;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function api(path) {
  const r = await fetch("https://api.kickoffapi.com/api/v2" + path, { headers: { "x-api-key": KEY } });
  if (!r.ok) { const e = new Error("HTTP " + r.status + " " + path); e.status = r.status; throw e; }
  return r.json();
}
async function fetchDay(date) {
  const rows = [];
  let cursor = "";
  for (let page = 0; page < 5; page++) {
    const d = await api("/fixtures?date=" + date + (cursor ? "&cursor=" + cursor : ""));
    const list = (d && d.response) || [];
    list.forEach(f => { if (f && f.id) rows.push(f); });
    const next = d && d.meta && d.meta.nextCursor;
    if (!next || !list.length) break;
    cursor = String(next);
  }
  return rows;
}
(async () => {
  const db = JSON.parse(fs.readFileSync("teamdata.json", "utf8"));
  const days = Object.keys(db.days).sort().reverse();
  let filled = 0, calls = 0;
  for (const d of days) {
    const rows = db.days[d] || [];
    if (!rows.length) continue;
    if (rows.every(r => r[5] != null && r[6] != null)) continue;
    if (calls >= 55) { console.log("call cap reached at " + d); break; }
    let list;
    try { list = await fetchDay(d); }
    catch (e) { console.log("skip " + d + ": " + e.message); if (e.status === 429) break; continue; }
    calls++;
    const by = {};
    list.forEach(f => {
      if (!f || !f.score || !f.score.fulltime) return;
      const ht = f.score.halftime;
      if (!ht || ht.home == null || ht.away == null) return;
      const k = [normName(f.league && f.league.name), normName(f.teams && f.teams.home && f.teams.home.name), normName(f.teams && f.teams.away && f.teams.away.name)].join("|");
      by[k] = [ht.home, ht.away];
    });
    rows.forEach(r => {
      if (r[5] != null && r[6] != null) return;
      const k = [normName(r[0]), normName(r[1]), normName(r[2])].join("|");
      if (by[k]) { r[5] = by[k][0]; r[6] = by[k][1]; filled++; }
    });
    console.log(d + ": " + rows.length + " rows, " + filled + " filled so far, " + calls + " calls");
    if (filled === 0 && calls >= 2) { console.log("No half-time scores coming back from the provider list; stopping backfill to protect quota"); break; }
    await sleep(2100);
  }
  fs.writeFileSync("teamdata.json", JSON.stringify(db));
  console.log("DONE: filled " + filled + " half-time scores across " + days.length + " days, " + calls + " API calls");
})();
