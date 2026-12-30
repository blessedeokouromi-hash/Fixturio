// One-off probe: does the Highlightly free (Basic) plan return per-player
// match box scores? Finds yesterday's matches, then reads one box score and
// prints one player's stat line in full so the fields are proven, not assumed.
const KEY = process.env.HIGHLIGHTLY_KEY || "";
const BASE = "https://soccer.highlightly.net";
const H = { "x-rapidapi-key": KEY };
async function get(path) {
  const r = await fetch(BASE + path, { headers: H, signal: AbortSignal.timeout(15000) });
  let j = null;
  try { j = await r.json(); } catch (e) {}
  return { status: r.status, j };
}
(async () => {
  if (!KEY) { console.log("NO KEY"); return; }
  const d = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const m = await get("/matches?date=" + d + "&limit=100");
  const rows = (m.j && m.j.data) || [];
  const finished = rows.filter(x => /finish|ft/i.test(String(x.status || "")));
  console.log("date", d, "matches:", rows.length, "finished:", finished.length);
  const leagues = [...new Set(rows.map(x => x.leagueName || x.league && x.league.name).filter(Boolean))];
  console.log("leagues seen:", leagues.slice(0, 12).join(", "), leagues.length > 12 ? "… +" + (leagues.length - 12) : "");
  const pick = finished[0] || rows[0];
  if (!pick) return;
  console.log("probe match:", JSON.stringify({ id: pick.id, h: pick.homeTeam && pick.homeTeam.name, a: pick.awayTeam && pick.awayTeam.name, st: pick.status }));
  const bs = await get("/box-score/" + pick.id);
  const arr = (bs.j && Array.isArray(bs.j) ? bs.j : (bs.j && bs.j.data)) || [];
  console.log("box-score status:", bs.status, "teams:", arr.length);
  for (const side of arr) {
    const ps = side.players || [];
    console.log("  side", side.team && side.team.name, "players:", ps.length);
    const p = ps.find(x => (x.statistics && x.statistics.shotsTotal) || x.matchRating);
    if (p) console.log("  sample player:", JSON.stringify({ name: p.name, min: p.minutesPlayed, rating: p.matchRating, st: p.statistics && { shots: p.statistics.shotsTotal, sot: p.statistics.shotsOnTarget, yellow: p.statistics.cardsYellow, red: p.statistics.cardsRed, goals: p.statistics.goalsScored, assists: p.statistics.assists } }));
  }
  const ts = await get("/statistics/" + pick.id);
  console.log("team statistics status:", ts.status, "keys:", ts.j && (Array.isArray(ts.j) ? ts.j.length + " rows" : Object.keys(ts.j).join(",")));
})();
