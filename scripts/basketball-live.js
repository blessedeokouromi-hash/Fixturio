// Refreshes live basketball games and scores: 1 API request per run.
// The free basketball plan has no live=all endpoint ("The Live field do not
// exist"), so this re-reads today's games by date and keeps the ones that
// are actually in play. Runs every 30 minutes: about 48 calls plus the
// daily build's ~25 stay under the 100/day cap. Skips itself when the
// day's budget is nearly out so live refreshes never push the account into
// suspension. A score the API has not reported is stored as null and shown
// as missing on the page, never guessed.
const fs = require("fs");
const { patchPicksFile } = require("./bb-live-patch.js");
const KEY = process.env.BASKETBALL_KEY;
const FLOOR = 3; // lowered Dec 24: with only a handful of calls left, one fresh refresh is worth more than a padded floor; resets at midnight UTC
const HOST = "https://v1.basketball.api-sports.io";
const INPLAY_SHORT = new Set(["Q1", "Q2", "Q3", "Q4", "OT", "BT", "HT", "LIVE"]);
const INPLAY_LONG = /quarter|halftime|over ?time|awaiting over|in ?play/i;

const { qArr } = require("./bb-live-patch.js");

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
    r = await fetch(HOST + "/games?date=" + date, { headers: { "x-apisports-key": KEY } });
  } catch (e) { console.log("Live refresh failed: " + (e && e.message || e)); return; }
  const rem = parseInt(r.headers.get("x-ratelimit-remaining") || "", 10);
  let d = null;
  try { d = await r.json(); } catch (e) { console.log("Live refresh: response was not JSON"); return; }
  if (d.errors && Object.keys(d.errors).length) {
    console.log("Skipped live refresh: " + JSON.stringify(d.errors));
    return;
  }
  // Freshen the whole day, not just in-play games: finished games get their
  // final status, scores and quarter splits, so the page never sits on a
  // frozen halftime snapshot. Same response, zero extra API calls.
  const allGames = (d.response || []).map((g) => ({
    id: g.id,
    status: (g.status && g.status.short) || null,
    sh: (g.scores && g.scores.home && g.scores.home.total != null) ? g.scores.home.total : null,
    sa: (g.scores && g.scores.away && g.scores.away.total != null) ? g.scores.away.total : null,
    qh: qArr(g.scores && g.scores.home),
    qa: qArr(g.scores && g.scores.away)
  }));
  let patched = { changed: 0 };
  try { patched = patchPicksFile("data/basketball.json", allGames, date); } catch (e) { patched = { changed: 0, err: String(e) }; }
  const games = (d.response || []).filter(g => {
    const st = g.status || {};
    const s = String(st.short || "").toUpperCase();
    return INPLAY_SHORT.has(s) || INPLAY_LONG.test(String(st.long || ""));
  }).map(g => ({
    id: g.id,
    time: g.time || null,
    status: (g.status && (g.status.short || g.status.long)) || null,
    league: (g.league && g.league.name) || null,
    country: (g.country && g.country.name) || null,
    home: (g.teams && g.teams.home && g.teams.home.name) || null,
    away: (g.teams && g.teams.away && g.teams.away.name) || null,
    // Total points; null = not reported yet, shown as missing on the page
    sh: (g.scores && g.scores.home && g.scores.home.total != null) ? g.scores.home.total : null,
    sa: (g.scores && g.scores.away && g.scores.away.total != null) ? g.scores.away.total : null,
    // Quarter-by-quarter scores when the API reports them (same call, free)
    qh: qArr(g.scores && g.scores.home),
    qa: qArr(g.scores && g.scores.away)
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
  console.log("Basketball live refresh: " + games.length + " live games" + (Number.isFinite(rem) ? ", " + rem + " API calls left today" : "") + ", day rows freshened: " + (patched.changed || 0) + (patched.err ? " (patch error: " + patched.err + ")" : ""));
})();
