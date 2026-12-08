// Collects basketball results for the prediction engine. Free-plan reality
// (probe run 48066595863): the plan allows games only for a +-1 day window
// around today ("try from 2026-12-07 to 2026-12-09") and league+season
// queries only for seasons 2022-2024. So history is built from two parts:
//   prior season: /games?league=ID&season=2024 (last completed season), one
//     call per league, pulled once per league;
//   current season: /games?date=<yesterday>, one call per day, always inside
//     the allowed window, so the store grows one day at a time.
// Finished games only, both scores present, same major-league filter the
// picks build uses. Nothing is invented: a game with no score is skipped.
// Writes data/basketball-results.json. The engine works purely from the
// stored file, zero extra API calls.
// --probe2: two calls checking that season=2024 games and yesterday's games
// both come back on the free plan.
const fs = require("fs");
const KEY = process.env.BASKETBALL_KEY;
const HOST = "https://v1.basketball.api-sports.io";
const OUT = "data/basketball-results.json";
const PRIOR_SEASON = "2024";
const KEEP = /nba|wnba|ncaa|euroleague|eurocup|aba|acb|liga acb|serie a|lega|bbl|pro a|lnb|nbdl|gleague|kbl|cba|bsl|tbsl|bsk|lbl|nbl|big v|bcl|basketball champions/i;
const PRIORITY = /nba|euroleague|ncaa|acb|cba|lnb|bbl|kbl|nbl|aba/i;
const FINISHED = new Set(["FT", "AOT", "OT"]);
const FINISHED_LONG = /^(finished|after ot|after overtime)/i;
const CUR_WINDOW_DAYS = 120;   // how much of the current season to keep
const PRIOR_LEAGUE_CAP = 30;   // max leagues pulled per run
const SLEEP_MS = 7500;
const QUOTA_FLOOR = 3;         // stop before the day's budget is out

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const today = () => new Date().toISOString().slice(0, 10);
const dayShift = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

async function call(path, remRef) {
  const r = await fetch(HOST + path, { headers: { "x-apisports-key": KEY } });
  const rem = parseInt(r.headers.get("x-ratelimit-remaining") || "", 10);
  if (Number.isFinite(rem)) remRef.v = rem;
  let d = null;
  try { d = await r.json(); } catch (e) { throw new Error("response was not JSON"); }
  if (d.errors && Object.keys(d.errors).length) {
    const e = new Error("api error " + JSON.stringify(d.errors).slice(0, 200));
    e.api = true;
    throw e;
  }
  return d.response || [];
}
const isFinished = (g) => (FINISHED.has(String((g.status && g.status.short) || "").toUpperCase())
  || FINISHED_LONG.test(String((g.status && g.status.long) || "")))
  && g.scores && g.scores.home && g.scores.home.total != null
  && g.scores.away && g.scores.away.total != null;
const keepGame = (g) => KEEP.test((g.league && g.league.name) || "");
const row = (g, s) => ({
  gid: g.id, s,
  d: String(g.date || "").slice(0, 10),
  lg: (g.league && g.league.name) || "",
  lgid: (g.league && g.league.id) || null,
  h: (g.teams && g.teams.home && g.teams.home.name) || "",
  a: (g.teams && g.teams.away && g.teams.away.name) || "",
  hs: g.scores.home.total, as: g.scores.away.total,
  st: (g.status && g.status.short) || ""
});

async function probe2() {
  const rem = { v: null };
  console.log("PROBE2 A: /games?league=132&season=2024 (NBA last completed season)");
  try {
    const rows = await call("/games?league=132&season=" + PRIOR_SEASON, rem);
    const fin = rows.filter(isFinished);
    const dates = fin.map((g) => String(g.date || "").slice(0, 10)).sort();
    console.log("A OK: " + rows.length + " games, " + fin.length + " finished-with-scores, dates " + (dates[0] || "?") + " to " + (dates[dates.length - 1] || "?"));
    const s = fin[0];
    if (s) console.log("sample: " + JSON.stringify({ d: s.date, h: s.teams.home.name, a: s.teams.away.name, hs: s.scores.home.total, as: s.scores.away.total }));
  } catch (e) { console.log("A BLOCKED: " + e.message); }
  await sleep(SLEEP_MS);
  console.log("PROBE2 B: /games?date=yesterday (inside the allowed window)");
  try {
    const rows = await call("/games?date=" + dayShift(today(), -1), rem);
    const fin = rows.filter((g) => keepGame(g) && isFinished(g));
    console.log("B OK: " + rows.length + " games total, " + fin.length + " finished in KEEP leagues, sample " + JSON.stringify(fin[0] ? { lg: fin[0].league.name, lgid: fin[0].league.id, h: fin[0].teams.home.name, hs: fin[0].scores.home.total } : null));
  } catch (e) { console.log("B BLOCKED: " + e.message); }
  console.log("PROBE2 done, remaining quota: " + (rem.v != null ? rem.v : "unknown"));
}

(async () => {
  fs.mkdirSync("data", { recursive: true });
  if (!KEY) { console.log("Skipped: no BASKETBALL_KEY"); return; }
  if (process.argv.includes("--probe2")) return probe2();
  const t = today();
  let store = { generated: null, last_date: null, leagues: [], prior_done: [], games: [] };
  try { store = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch (e) {}
  store.games = Array.isArray(store.games) ? store.games : [];
  store.leagues = Array.isArray(store.leagues) ? store.leagues : [];
  store.prior_done = Array.isArray(store.prior_done) ? store.prior_done : [];
  const seen = new Set(store.games.map((g) => g.gid));
  const regById = {};
  store.leagues.forEach((l) => (regById[l.id] = l));
  const rem = { v: null };
  let calls = 0, added = 0;

  // 1) yesterday's finished games (the current-season feed; also discovers
  // the league ids the prior-season pull needs)
  const yd = dayShift(t, -1);
  let needYday = !store.last_date || store.last_date < yd;
  if (needYday) {
    const rows = await call("/games?date=" + yd, rem); calls++;
    for (const g of rows) {
      if (!keepGame(g)) continue;
      const lid = g.league && g.league.id;
      if (lid && !regById[lid]) { regById[lid] = { id: lid, name: g.league.name }; store.leagues.push(regById[lid]); }
      if (isFinished(g) && !seen.has(g.id)) { store.games.push(row(g, "cur")); added++; }
    }
    store.last_date = yd;
    console.log("Yesterday " + yd + ": " + added + " new results, " + store.leagues.length + " KEEP leagues known");
  } else console.log("Yesterday already collected through " + store.last_date);

  // 2) prior-season pulls, highest-profile leagues first, capped per run
  const todo = store.leagues
    .filter((l) => !store.prior_done.some((p) => String(p.id) === String(l.id)))
    .sort((x, y) => (PRIORITY.test(y.name) ? 1 : 0) - (PRIORITY.test(x.name) ? 1 : 0));
  let pulled = 0, blocked = 0;
  for (const l of todo) {
    if (pulled >= PRIOR_LEAGUE_CAP) { console.log("Prior-season pull cap reached for today"); break; }
    if (rem.v != null && rem.v < QUOTA_FLOOR) { console.log("Stopping: only " + rem.v + " calls left today (floor " + QUOTA_FLOOR + ")"); break; }
    try {
      const rows = await call("/games?league=" + l.id + "&season=" + PRIOR_SEASON, rem); calls++;
      let n = 0;
      for (const g of rows) if (isFinished(g) && !seen.has(g.id)) { store.games.push(row(g, "prior")); seen.add(g.id); n++; added++; }
      store.prior_done.push({ id: l.id, name: l.name, games: n });
      pulled++;
      console.log("Prior " + l.name + " (" + l.id + "): +" + n + " results");
      await sleep(SLEEP_MS);
    } catch (e) {
      store.prior_done.push({ id: l.id, name: l.name, games: 0, blocked: true });
      blocked++;
      console.log("Prior " + l.name + " (" + l.id + "): unavailable, recorded: " + e.message.slice(0, 120));
      await sleep(SLEEP_MS);
    }
  }

  // 3) trim the current-season window; prior-season games are kept whole
  const cutoff = dayShift(t, -CUR_WINDOW_DAYS);
  store.games = store.games.filter((g) => g.s === "prior" || g.d >= cutoff);
  store.generated = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(store));
  const cur = store.games.filter((g) => g.s === "cur").length, pri = store.games.filter((g) => g.s === "prior").length;
  console.log("Basketball history: +" + added + " results, " + calls + " API calls, " + pulled + " prior seasons pulled, " + blocked + " unavailable; store now " + cur + " current + " + pri + " prior-season results; quota left " + (rem.v != null ? rem.v : "unknown"));
})().catch((e) => { console.error("Basketball history failed: " + (e && e.message ? e.message : e)); process.exit(1); });
