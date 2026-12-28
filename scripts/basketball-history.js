// Collects basketball results for the prediction engine. Free-plan reality
// (probe runs 48066595863 + 48067145842): the plan allows games only inside
// a +-1 day window around today, and league+season queries only for seasons
// 2022-2024. So the store is built from two parts:
//   prior season: /games?league=ID&season=2024-2025 (last completed season),
//     one call per league, pulled once (season format tried 2024-2025, then
//     2024, since the API rejected bare "2024" with zero rows);
//   current season: /games?date=<yesterday>, one call per day, always inside
//     the allowed window, so the store grows one day at a time.
// Finished games only, both scores present, same major-league filter the
// picks build uses. Nothing is invented: a game with no score is skipped.
// Writes data/basketball-results.json (committed by the engine workflow so
// each day accrues). The engine works purely from the stored file.
const fs = require("fs");
const budget = require("./bb-budget.js");
const KEY = process.env.BASKETBALL_KEY;
const HOST = "https://v1.basketball.api-sports.io";
const OUT = "data/basketball-results.json";
const PRIOR_SEASONS = ["2024-2025", "2024"];
const KEEP = /nba|wnba|ncaa|euroleague|eurocup|aba|acb|liga acb|serie a|lega|bbl|pro a|lnb|nbdl|gleague|kbl|cba|bsl|tbsl|bsk|lbl|nbl|big v|bcl|basketball champions/i;
const PRIORITY = /nba|euroleague|ncaa|acb|cba|lnb|bbl|kbl|nbl|aba/i;
const FINISHED = new Set(["FT", "AOT", "OT"]);
const FINISHED_LONG = /^(finished|after ot|after overtime)/i;
const CUR_WINDOW_DAYS = 120;   // how much of the current season to keep
const PRIOR_LEAGUE_CAP = 30;   // max prior pulls per run
const SLEEP_MS = 7500;
const QUOTA_FLOOR = 3;         // stop before the day's budget is out

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const today = () => new Date().toISOString().slice(0, 10);
const dayShift = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

async function call(path, remRef) {
  if (!budget.charge("results", 1, "basketball-history.js", path)) { console.log("basketball budget: results ceiling reached; stopping history pulls"); return []; }
  const r = await fetch(HOST + path, { headers: { "x-apisports-key": KEY } });
  const rem = parseInt(r.headers.get("x-ratelimit-remaining") || "", 10);
  if (Number.isFinite(rem)) remRef.v = rem;
  let d = null;
  try { d = await r.json(); } catch (e) { throw new Error("response was not JSON"); }
  if (d.errors && Object.keys(d.errors).length) {
    const e = new Error("api error " + JSON.stringify(d.errors).slice(0, 160));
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
const qrow = (g) => {
  const sc = g.scores;
  if (!sc || !sc.home || !sc.away) return null;
  const q = (t) => [t.quarter_1, t.quarter_2, t.quarter_3, t.quarter_4].map((x) => (x == null ? null : x));
  const qh = q(sc.home), qa = q(sc.away);
  if (qh.every((x) => x == null) && qa.every((x) => x == null)) return null;
  return { h: qh, a: qa, oh: sc.home.over_time == null ? null : sc.home.over_time, oa: sc.away.over_time == null ? null : sc.away.over_time };
};
const row = (g, s) => ({
  gid: g.id, s,
  d: String(g.date || "").slice(0, 10),
  lg: (g.league && g.league.name) || "",
  lgid: (g.league && g.league.id) || null,
  h: (g.teams && g.teams.home && g.teams.home.name) || "",
  a: (g.teams && g.teams.away && g.teams.away.name) || "",
  hs: g.scores.home.total, as: g.scores.away.total,
  st: (g.status && g.status.short) || "",
  qs: qrow(g)
});

async function probe2() {
  const rem = { v: null };
  for (const q of ["league=132&season=2024-2025", "league=132&season=2024"]) {
    console.log("PROBE3 /games?" + q);
    try {
      const rows = await call("/games?" + q, rem);
      const fin = rows.filter(isFinished);
      const dates = fin.map((g) => String(g.date || "").slice(0, 10)).sort();
      console.log("OK: " + rows.length + " games, " + fin.length + " finished-with-scores, dates " + (dates[0] || "?") + " to " + (dates[dates.length - 1] || "?"));
      const s2 = fin[0];
      if (s2) console.log("sample: " + JSON.stringify({ d: s2.date, lg: s2.league.name, h: s2.teams.home.name, a: s2.teams.away.name, hs: s2.scores.home.total, as: s2.scores.away.total, st: s2.status.short }));
    } catch (e) { console.log("BLOCKED: " + e.message); }
    await sleep(SLEEP_MS);
  }
  console.log("PROBE3 done, remaining quota: " + (rem.v != null ? rem.v : "unknown"));
}

(async () => {
  fs.mkdirSync("data", { recursive: true });
  if (!KEY) { console.log("Skipped: no BASKETBALL_KEY"); return; }
  if (process.argv.includes("--probe2")) return probe2();
  const t = today();
  let store = { generated: null, last_date: null, leagues: [], prior_done: [], games: [], quota: null };
  try { store = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch (e) {}
  store.games = Array.isArray(store.games) ? store.games : [];
  store.leagues = Array.isArray(store.leagues) ? store.leagues : [];
  store.prior_done = Array.isArray(store.prior_done) ? store.prior_done : [];
  const seen = new Set(store.games.map((g) => g.gid));
  const regById = {};
  store.leagues.forEach((l) => (regById[l.id] = l));
  const rem = { v: null };
  let calls = 0, added = 0;
  const noteQuota = () => { if (rem.v != null) store.quota = { date: t, remaining: rem.v }; };

  // 1) yesterday's finished games (the current-season feed; also discovers
  // the league ids the prior-season pull needs)
  const yd = dayShift(t, -1);
  if (!store.last_date || store.last_date < yd) {
    const rows = await call("/games?date=" + yd, rem); calls++; noteQuota();
    for (const g of rows) {
      if (!keepGame(g)) continue;
      const lid = g.league && g.league.id;
      if (lid && !regById[lid]) { regById[lid] = { id: lid, name: g.league.name }; store.leagues.push(regById[lid]); }
      if (isFinished(g) && !seen.has(g.id)) { store.games.push(row(g, "cur")); seen.add(g.id); added++; }
    }
    store.last_date = yd;
    console.log("Yesterday " + yd + ": " + added + " new results, " + store.leagues.length + " KEEP leagues known");
  } else console.log("Yesterday already collected through " + store.last_date);

  // 2) prior-season pulls, highest-profile leagues first, capped per run.
  // A league that came back with zero results is retried on a later run
  // (the season format was the suspect); a league the plan refuses outright
  // is recorded as blocked and never retried.
  const todo = store.leagues
    .filter((l) => {
      const p = store.prior_done.find((x) => String(x.id) === String(l.id));
      return !p || (!p.blocked && !(p.games > 0) && (p.attempts || 0) < 3);
    })
    .sort((x, y) => (PRIORITY.test(y.name) ? 1 : 0) - (PRIORITY.test(x.name) ? 1 : 0));
  let pulled = 0, blocked = 0;
  for (const l of todo) {
    if (pulled >= PRIOR_LEAGUE_CAP) { console.log("Prior-season pull cap reached for today"); break; }
    if (rem.v != null && rem.v < QUOTA_FLOOR) { console.log("Stopping: only " + rem.v + " calls left today (floor " + QUOTA_FLOOR + ")"); break; }
    const prev = store.prior_done.find((x) => String(x.id) === String(l.id));
    store.prior_done = store.prior_done.filter((x) => String(x.id) !== String(l.id));
    let done = null, allErr = true;
    for (const season of PRIOR_SEASONS) {
      try {
        const rows = await call("/games?league=" + l.id + "&season=" + season, rem); calls++; noteQuota();
        allErr = false;
        let n = 0;
        for (const g of rows) if (isFinished(g) && !seen.has(g.id)) { store.games.push(row(g, "prior")); seen.add(g.id); n++; added++; }
        console.log("Prior " + l.name + " (" + l.id + ", season " + season + "): +" + n + " results");
        if (n > 0) { done = { id: l.id, name: l.name, season, games: n, attempts: (prev && prev.attempts || 0) + 1 }; break; }
      } catch (e) {
        console.log("Prior " + l.name + " (" + l.id + ", season " + season + "): refused: " + e.message.slice(0, 110));
        await sleep(SLEEP_MS);
      }
    }
    if (!done) {
      // every failure stays retryable (bounded by 3 attempts): the plan
      // refused messages can name a season range, and a bare season value
      // came back with zero rows once already, so a later run retries with
      // the other season format instead of giving up on the league
      done = { id: l.id, name: l.name, games: 0, attempts: (prev && prev.attempts || 0) + 1 };
    } else pulled++;
    store.prior_done.push(done);
    await sleep(SLEEP_MS);
    if (rem.v != null && rem.v < QUOTA_FLOOR) { console.log("Stopping: only " + rem.v + " calls left today (floor " + QUOTA_FLOOR + ")"); break; }
  }

  // 3) trim the current-season window; prior-season games are kept whole
  const cutoff = dayShift(t, -CUR_WINDOW_DAYS);
  store.games = store.games.filter((g) => g.s === "prior" || g.d >= cutoff);
  store.generated = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(store));
  const cur = store.games.filter((g) => g.s === "cur").length, pri = store.games.filter((g) => g.s === "prior").length;
  console.log("Basketball history: +" + added + " results, " + calls + " API calls, " + pulled + " prior seasons pulled, " + blocked + " refused; store now " + cur + " current + " + pri + " prior-season results; quota left " + (rem.v != null ? rem.v : "unknown"));
})().catch((e) => {
  const msg = e && e.message ? e.message : String(e);
  // Provider-side daily-quota suspensions are not a bug: skip quietly and let
  // the rest of the daily workflow continue (history just waits for tomorrow).
  if (/suspended/i.test(msg)) {
    console.log("basketball history skipped: API account suspended (" + msg.slice(0, 140) + "). Existing history store untouched.");
    process.exit(0);
  }
  console.error("Basketball history failed: " + msg);
  process.exit(1);
});
