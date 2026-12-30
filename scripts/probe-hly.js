// One-off probe: does the Highlightly free (Basic) plan return per-player
// match box scores? Prints the raw status shape first, then one real player
// stat line so the fields are proven, not assumed.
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
  for (const d of [new Date(Date.now() - 86400000).toISOString().slice(0, 10), new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10)]) {
    const m = await get("/matches?date=" + d + "&limit=100");
    const rows = (m.j && m.j.data) || [];
    console.log("date", d, "matches:", rows.length);
    if (!rows.length) continue;
    const counts = {};
    for (const x of rows) counts[JSON.stringify(x.status)] = (counts[JSON.stringify(x.status)] || 0) + 1;
    console.log("status counts:", JSON.stringify(counts));
    console.log("raw row:", JSON.stringify(rows[0]).slice(0, 320));
    // finished: big leagues with kickoffs before now
    const cutoff = Date.now() / 1000 - 2 * 3600;
    const done = rows.filter(x => x.state && x.state.description && /finish/i.test(x.state.description));
    console.log("finished (cutoff rule):", done.length, done.length ? JSON.stringify(done[0]).slice(0, 300) : "");
    const BIG = /premier league|championship|league one|primeira|pro league|premiership|ligue 1|eredivisie|s.rgers lig|first division/i;
    const pick = done.find(x => BIG.test(String((x.league && (x.league.name || x.league)) || ""))) || done[0];
    if (pick) {
      const lg = (pick.league && (pick.league.name || pick.league)) || "?";
      console.log("picked:", lg, pick.homeTeam && pick.homeTeam.name, "v", pick.awayTeam && pick.awayTeam.name, "id", pick.id);
      const lu = await get("/lineups/" + pick.id);
      const luArr = (lu.j && lu.j.data) || lu.j || [];
      console.log("lineups status:", lu.status, "teams:", Array.isArray(luArr) ? luArr.length : "?", "first side players:", Array.isArray(luArr) && luArr[0] && (luArr[0].players || luArr[0].startXI || []).length);
      const bs = await get("/box-score/" + pick.id);
      const arr = (bs.j && Array.isArray(bs.j) ? bs.j : (bs.j && bs.j.data)) || [];
      console.log("box-score", pick.id, "status:", bs.status, "teams:", arr.length);
      for (const side of arr) {
        const ps = side.players || [];
        const p = ps.find(x => x.statistics && (x.statistics.shotsTotal != null || x.statistics.cardsYellow != null));
        console.log("  side", side.team && side.team.name, "players:", ps.length);
        if (p) console.log("  player:", JSON.stringify({ name: p.name, pos: p.position, min: p.minutesPlayed, rating: p.matchRating, stats: p.statistics }));
      }
      break;
    }
  }
})();
