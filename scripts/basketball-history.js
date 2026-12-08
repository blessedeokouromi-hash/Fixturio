// Collects finished results for the basketball prediction engine: one API
// request per day, only for days the local store does not have yet.
// Writes data/basketball-results.json: { generated, last_date, days: [d...], games: [...] }
// Games kept: the same major-league filter the picks build uses, finished
// games only, both scores present. A game the API has no score for is
// skipped, never invented. Runs before the daily build; the engine then
// works purely from the stored file, zero extra API calls.
// --probe: spend at most 2 calls checking what the free plan allows for
// history (league+season queries, past-date queries) and print the answer.
const fs = require("fs");
const KEY = process.env.BASKETBALL_KEY;
const HOST = "https://v1.basketball.api-sports.io";
const OUT = "data/basketball-results.json";
const KEEP = /nba|wnba|ncaa|euroleague|eurocup|aba|acb|liga acb|serie a|lega|bbl|pro a|lnb|nbdl|gleague|kbl|cba|bsl|tbsl|bsk|lbl|nbl|big v|bcl|basketball champions/i;
const FINISHED = new Set(["FT", "AOT", "OT"]);
const FINISHED_LONG = /^(finished|after ot|after overtime)/i;
const WINDOW_DAYS = 120;      // keep at most this many days of results
const BACKFILL_DAYS = 28;     // how far back the first run reaches
const SLEEP_MS = 7500;
const QUOTA_FLOOR = 6;        // stop collecting before the day's budget is out

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const today = () => new Date().toISOString().slice(0, 10);
const dayShift = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

async function call(path, remainingRef) {
  const r = await fetch(HOST + path, { headers: { "x-apisports-key": KEY } });
  const rem = parseInt(r.headers.get("x-ratelimit-remaining") || "", 10);
  if (Number.isFinite(rem)) remainingRef.v = rem;
  let d = null;
  try { d = await r.json(); } catch (e) { throw new Error("response was not JSON"); }
  if (d.errors && Object.keys(d.errors).length) {
    const e = new Error("api error " + JSON.stringify(d.errors).slice(0, 200));
    e.api = true;
    throw e;
  }
  return d.response || [];
}

const gameRow = (g) => ({
  gid: g.id,
  d: String(g.date || "").slice(0, 10),
  lg: (g.league && g.league.name) || "",
  lgid: (g.league && g.league.id) || null,
  h: (g.teams && g.teams.home && g.teams.home.name) || "",
  a: (g.teams && g.teams.away && g.teams.away.name) || "",
  hs: g.scores && g.scores.home && g.scores.home.total != null ? g.scores.home.total : null,
  as: g.scores && g.scores.away && g.scores.away.total != null ? g.scores.away.total : null,
  st: (g.status && g.status.short) || ""
});
const isFinished = (g) => (FINISHED.has(String((g.status && g.status.short) || "").toUpperCase())
  || FINISHED_LONG.test(String((g.status && g.status.long) || "")))
  && g.scores && g.scores.home && g.scores.home.total != null
  && g.scores.away && g.scores.away.total != null;
const keepGame = (g) => KEEP.test((g.league && g.league.name) || "");

async function probe() {
  const rem = { v: null };
  console.log("PROBE A: /games?league=132&season=2026-2027 (NBA by season)");
  try {
    const rows = await call("/games?league=132&season=2026-2027", rem);
    const fin = rows.filter(isFinished).length;
    console.log("A OK: " + rows.length + " games, " + fin + " finished-with-scores, sample " + JSON.stringify(rows[0] ? { h: rows[0].teams.home.name, a: rows[0].teams.away.name, hs: rows[0].scores.home.total, st: rows[0].status.short } : null));
  } catch (e) { console.log("A BLOCKED: " + e.message); }
  await sleep(SLEEP_MS);
  console.log("PROBE B: /games?date=2026-12-06 (a past date)");
  try {
    const rows = await call("/games?date=2026-12-06", rem);
    const fin = rows.filter(isFinished).length;
    const kept = rows.filter(keepGame).length;
    const keptFin = rows.filter((g) => keepGame(g) && isFinished(g)).length;
    const s = rows.find((g) => keepGame(g) && isFinished(g));
    console.log("B OK: " + rows.length + " games total, " + fin + " finished-with-scores, " + kept + " in KEEP leagues (" + keptFin + " finished), sample " + JSON.stringify(s ? { lg: s.league.name, h: s.teams.home.name, a: s.teams.away.name, hs: s.scores.home.total, as: s.scores.away.total } : null));
  } catch (e) { console.log("B BLOCKED: " + e.message); }
  console.log("PROBE done, remaining quota: " + (rem.v != null ? rem.v : "unknown"));
}

(async () => {
  fs.mkdirSync("data", { recursive: true });
  if (!KEY) { console.log("Skipped: no BASKETBALL_KEY"); return; }
  if (process.argv.includes("--probe")) return probe();
  const t = today();
  let store = { generated: null, last_date: null, days: [], games: [] };
  try { store = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch (e) {}
  store.games = Array.isArray(store.games) ? store.games : [];
  store.days = Array.isArray(store.days) ? store.days : [];
  const done = new Set(store.days);
  // collect from the first missing day up to yesterday; the store starts at
  // BACKFILL_DAYS ago on the first run
  let from = store.last_date ? dayShift(store.last_date, 1) : dayShift(t, -BACKFILL_DAYS);
  let to = dayShift(t, -1);
  const rem = { v: null };
  let added = 0, daysDone = 0, calls = 0;
  for (let d = from; d <= to; d = dayShift(d, 1)) {
    if (rem.v != null && rem.v < QUOTA_FLOOR) { console.log("Stopping: only " + rem.v + " calls left today (floor " + QUOTA_FLOOR + ")"); break; }
    let rows;
    try { rows = await call("/games?date=" + d, rem); calls++; }
    catch (e) {
      console.log("Day " + d + " failed: " + e.message);
      if (e.api) break; // plan/limit errors: stop, try again tomorrow
      continue;
    }
    await sleep(SLEEP_MS);
    const kept = rows.filter((g) => keepGame(g) && isFinished(g)).map(gameRow);
    const seen = new Set(store.games.map((g) => g.gid));
    for (const g of kept) if (!seen.has(g.gid)) { store.games.push(g); added++; }
    done.add(d); daysDone++;
    console.log("Day " + d + ": " + kept.length + " kept results");
    if (rem.v != null && rem.v < QUOTA_FLOOR) { console.log("Stopping: only " + rem.v + " calls left today (floor " + QUOTA_FLOOR + ")"); break; }
  }
  // trim the window
  const cutoff = dayShift(t, -WINDOW_DAYS);
  store.games = store.games.filter((g) => g.d >= cutoff);
  store.days = store.days.filter((d) => d >= cutoff).concat([...done].filter((d) => d >= cutoff));
  store.days = [...new Set(store.days)].sort();
  store.last_date = store.days.length ? store.days[store.days.length - 1] : null;
  store.generated = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(store));
  console.log("Basketball history: +" + added + " results over " + daysDone + " new day(s), " + calls + " API calls, " + store.games.length + " stored, window back to " + cutoff + ", quota left " + (rem.v != null ? rem.v : "unknown"));
})().catch((e) => { console.error("Basketball history failed: " + (e && e.message ? e.message : e)); process.exit(1); });
