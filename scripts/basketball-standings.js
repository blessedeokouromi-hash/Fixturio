// Builds standings for the top basketball leagues only (NBA, Euroleague):
// 2 API calls per run, weekly, inside the free plan cap. A league that
// comes back empty or errors is skipped, never faked; the page shows only
// what the data source actually returned.
const fs = require("fs");
const KEY = process.env.BASKETBALL_KEY;
const SEASON = "2026-2027";
const LEAGUES = [
  { id: 132, name: "NBA", country: "USA" },
  { id: 123, name: "Euroleague", country: "Europe" }
];

(async () => {
  fs.mkdirSync("data", { recursive: true });
  if (!KEY) { console.log("Skipped: no BASKETBALL_KEY"); return; }
  const out = { season: SEASON, generated: new Date().toISOString(), leagues: [] };
  for (const L of LEAGUES) {
    let d = null;
    try {
      const r = await fetch("https://v1.basketball.api-sports.io/standings?league=" + L.id + "&season=" + SEASON, { headers: { "x-apisports-key": KEY } });
      d = await r.json();
    } catch (e) { console.log(L.name + ": request failed (" + (e && e.message || e) + ")"); continue; }
    if (d.errors && Object.keys(d.errors).length) { console.log(L.name + ": skipped: " + JSON.stringify(d.errors)); continue; }
    const rows = (d.response && d.response[0]) || [];
    if (!rows.length) { console.log(L.name + ": no standings returned for " + SEASON); continue; }
    // Group names (NBA conferences) come straight from the API, never invented
    out.leagues.push({
      id: L.id,
      name: (rows[0].league && rows[0].league.name) || L.name,
      country: (rows[0].country && rows[0].country.name) || L.country,
      rows: rows.map(x => ({
        pos: x.position || null,
        group: x.group || null,
        team: (x.team && x.team.name) || null,
        w: x.games && x.games.win && x.games.win.total,
        l: x.games && x.games.lose && x.games.lose.total,
        pct: x.games && x.games.win && x.games.win.percentage,
        played: x.games && x.games.played,
        form: x.form || null
      }))
    });
    console.log(L.name + ": " + rows.length + " rows");
  }
  if (!out.leagues.length) { console.log("No standings saved: every league came back empty or blocked"); return; }
  fs.writeFileSync("data/basketball-standings.json", JSON.stringify(out));
  console.log("Basketball standings: " + out.leagues.length + " leagues saved");
})();
