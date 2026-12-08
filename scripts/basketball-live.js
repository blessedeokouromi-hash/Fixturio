// Refreshes live basketball games and scores: 1 API request per run.
// Runs every 30 minutes on the free basketball plan (100 calls/day): about
// 48 live calls plus the daily build's ~25 stay under the cap. Skips itself
// when the day's budget is nearly out so live refreshes never push the
// account into suspension. A score the API has not reported is stored as
// null and shown as missing on the page, never guessed.
const fs = require("fs");
const KEY = process.env.BASKETBALL_KEY;
const FLOOR = 10;

(async () => {
  fs.mkdirSync("data", { recursive: true });
  if (!KEY) { console.log("Skipped: no BASKETBALL_KEY"); return; }
  const date = new Date().toISOString().slice(0, 10);
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync("data/basketball-live.json", "utf8")); } catch (e) {}
  const prevRem = prev && prev.quota && prev.quota.date === date && typeof prev.quota.remaining === "number" ? prev.quota.remaining : null;
  if (prevRem != null && prevRem < FLOOR) {
    console.log("Skipped: only " + prevRem + " basketball API calls left today (floor " + FLOOR + ")");
    return;
  }
  let r;
  try {
    r = await fetch("https://v1.basketball.api-sports.io/games?live=all", { headers: { "x-apisports-key": KEY } });
  } catch (e) { console.log("Live refresh failed: " + (e && e.message || e)); return; }
  const rem = parseInt(r.headers.get("x-ratelimit-remaining") || "", 10);
  let d = null;
  try { d = await r.json(); } catch (e) { console.log("Live refresh: response was not JSON"); return; }
  if (d.errors && Object.keys(d.errors).length) {
    console.log("Skipped live refresh: " + JSON.stringify(d.errors));
    return;
  }
  const games = (d.response || []).map(g => ({
    id: g.id,
    time: g.time || null,
    status: (g.status && (g.status.short || g.status.long)) || null,
    league: (g.league && g.league.name) || null,
    country: (g.country && g.country.name) || null,
    home: (g.teams && g.teams.home && g.teams.home.name) || null,
    away: (g.teams && g.teams.away && g.teams.away.name) || null,
    // Total points; null = not reported yet, shown as missing on the page
    sh: (g.scores && g.scores.home && g.scores.home.total != null) ? g.scores.home.total : null,
    sa: (g.scores && g.scores.away && g.scores.away.total != null) ? g.scores.away.total : null
  }));
  const sig = games.map(g => g.id + ":" + g.sh + ":" + g.sa + ":" + g.status).join("|");
  const prevSig = prev && Array.isArray(prev.games) ? prev.games.map(g => g.id + ":" + g.sh + ":" + g.sa + ":" + g.status).join("|") : "";
  const remDiff = (Number.isFinite(rem) && Number.isFinite(prevRem)) ? Math.abs(rem - prevRem) : Infinity;
  // Save nothing when neither the games nor the budget moved enough: keeps
  // the commit history from filling with identical refreshes.
  if (sig === prevSig && remDiff < 4) {
    console.log("No change worth saving (" + games.length + " live games)");
    return;
  }
  fs.writeFileSync("data/basketball-live.json", JSON.stringify({
    date, generated: new Date().toISOString(),
    quota: { date, remaining: Number.isFinite(rem) ? rem : (prevRem != null ? prevRem : null) },
    games
  }));
  console.log("Basketball live refresh: " + games.length + " live games" + (Number.isFinite(rem) ? ", " + rem + " API calls left today" : ""));
})();
