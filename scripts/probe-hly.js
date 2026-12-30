// One-off probe: does the Highlightly free (Basic) plan return per-player
// match box scores for a top league? Tries the biggest leagues first and
// prints one real player stat line so the fields are proven, not assumed.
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
  for (const league of ["Premier League", "Championship", "Ligue 1"]) {
    const m = await get("/matches?date=" + d + "&leagueName=" + encodeURIComponent(league));
    const rows = (m.j && m.j.data) || [];
    const done = rows.filter(x => x.state && x.state.description && /finish/i.test(x.state.description));
    console.log(league + ": matches " + rows.length + ", finished " + done.length);
    const pick = done[0];
    if (!pick) continue;
    console.log("picked id " + pick.id, pick.homeTeam && pick.homeTeam.name, "v", pick.awayTeam && pick.awayTeam.name);
    const bs = await get("/box-score/" + pick.id);
    const arr = (bs.j && Array.isArray(bs.j) ? bs.j : (bs.j && bs.j.data)) || [];
    console.log("box-score status:", bs.status, "teams:", arr.length);
    for (const side of arr) {
      const ps = side.players || [];
      console.log("  side", side.team && side.team.name, "players:", ps.length);
      const p = ps.find(x => x.statistics && (x.statistics.shotsTotal != null || x.statistics.cardsYellow != null));
      if (p) console.log("  player:", JSON.stringify({ name: p.name, pos: p.position, min: p.minutesPlayed, rating: p.matchRating, stats: p.statistics }));
    }
    if (arr.length) break;
  }
})();
