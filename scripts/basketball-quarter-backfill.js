// Backfills per-quarter scores into the stored prior-season results. The
// collector started capturing quarter scores on 2026-12-17, so every
// prior-season row pulled before that date has no quarters. The free plan
// does return quarter scores on season queries (probe run 51435704439:
// NBA 2024-25 came back 1383/1386 with quarter scores), so this re-pulls
// each stored league's prior season once and merges the quarter block into
// the existing rows by game id, never touching the scores already stored.
// One league costs one call; the run stops before the day's budget is out
// and finishes the rest on a later run.
const fs = require("fs");
const KEY = process.env.BASKETBALL_KEY;
const HOST = "https://v1.basketball.api-sports.io";
const OUT = "data/basketball-results.json";
const PRIOR_SEASONS = ["2024-2025", "2024"];
const LEAGUE_CAP = 25;
const SLEEP_MS = 7500;
const QUOTA_FLOOR = 5;
const FINISHED = new Set(["FT", "AOT", "OT"]);
const FINISHED_LONG = /^(finished|after ot|after overtime)/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(path, remRef) {
  const r = await fetch(HOST + path, { headers: { "x-apisports-key": KEY } });
  const rem = parseInt(r.headers.get("x-ratelimit-remaining") || "", 10);
  if (Number.isFinite(rem)) remRef.v = rem;
  let d = null;
  try { d = await r.json(); } catch (e) { throw new Error("response was not JSON"); }
  if (d.errors && Object.keys(d.errors).length) throw new Error("api error " + JSON.stringify(d.errors).slice(0, 160));
  return d.response || [];
}
const qrow = (g) => {
  const sc = g.scores;
  if (!sc || !sc.home || !sc.away) return null;
  const q = (t) => [t.quarter_1, t.quarter_2, t.quarter_3, t.quarter_4];
  const qh = q(sc.home), qa = q(sc.away);
  if (qh.every((x) => x == null) && qa.every((x) => x == null)) return null;
  return { h: qh, a: qa, oh: sc.home.over_time == null ? null : sc.home.over_time, oa: sc.away.over_time == null ? null : sc.away.over_time };
};
(async () => {
  if (!KEY) { console.log("Skipped: no BASKETBALL_KEY"); return; }
  let store = JSON.parse(fs.readFileSync(OUT, "utf8"));
  store.games = Array.isArray(store.games) ? store.games : [];
  store.leagues = Array.isArray(store.leagues) ? store.leagues : [];
  store.prior_done = Array.isArray(store.prior_done) ? store.prior_done : [];
  const byId = new Map(store.games.map((g) => [String(g.gid), g]));
  const before = store.games.filter((g) => g.qs && g.qs.h && g.qs.h.every((x) => x != null) && g.qs.a && g.qs.a.every((x) => x != null)).length;
  const todo = store.leagues.filter((l) => {
    const p = store.prior_done.find((x) => String(x.id) === String(l.id));
    return p && p.games > 0 && !p.quarters_done;
  });
  console.log("Leagues needing a quarter backfill: " + todo.length + " (done already: " + store.prior_done.filter((p) => p.quarters_done).length + ")");
  const rem = { v: null };
  let pulled = 0, filled = 0, newrows = 0;
  for (const l of todo) {
    if (pulled >= LEAGUE_CAP) { console.log("League cap reached for this run"); break; }
    if (rem.v != null && rem.v < QUOTA_FLOOR) { console.log("Stopping: only " + rem.v + " calls left today (floor " + QUOTA_FLOOR + ")"); break; }
    const prev = store.prior_done.find((x) => String(x.id) === String(l.id));
    let seasonUsed = prev.season || PRIOR_SEASONS[0];
    let ok = false;
    for (const season of [seasonUsed, ...PRIOR_SEASONS.filter((s) => s !== seasonUsed)]) {
      try {
        const rows = await call("/games?league=" + l.id + "&season=" + season, rem);
        seasonUsed = season; ok = true;
        let f = 0, n = 0;
        for (const g of rows) {
          const fin = (FINISHED.has(String((g.status && g.status.short) || "").toUpperCase()) || FINISHED_LONG.test(String((g.status && g.status.long) || ""))) && g.scores && g.scores.home && g.scores.home.total != null;
          if (!fin) continue;
          const qs = qrow(g);
          if (!qs) continue;
          const ex = byId.get(String(g.id));
          if (ex) {
            if (!ex.qs || !ex.qs.h || ex.qs.h.every((x) => x == null)) { ex.qs = qs; f++; filled++; }
          } else {
            const row = { gid: g.id, s: "prior", d: String(g.date || "").slice(0, 10), lg: (g.league && g.league.name) || l.name, lgid: (g.league && g.league.id) || l.id, h: (g.teams && g.teams.home && g.teams.home.name) || "", a: (g.teams && g.teams.away && g.teams.away.name) || "", hs: g.scores.home.total, as: g.scores.away.total, st: (g.status && g.status.short) || "", qs };
            store.games.push(row); byId.set(String(g.id), row); n++; newrows++;
          }
        }
        console.log(l.name + " (" + l.id + ", season " + season + "): quarters filled on " + f + " stored rows, +" + n + " new quarter rows");
        break;
      } catch (e) {
        console.log(l.name + " (" + l.id + ", season " + season + "): refused: " + e.message.slice(0, 110));
        await sleep(SLEEP_MS);
      }
    }
    if (ok) {
      store.prior_done = store.prior_done.filter((x) => String(x.id) !== String(l.id));
      store.prior_done.push(Object.assign({}, prev, { season: seasonUsed, quarters_done: true }));
      pulled++;
    }
    await sleep(SLEEP_MS);
    if (rem.v != null && rem.v < QUOTA_FLOOR) { console.log("Stopping: only " + rem.v + " calls left today (floor " + QUOTA_FLOOR + ")"); break; }
  }
  store.generated = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(store));
  const after = store.games.filter((g) => g.qs && g.qs.h && g.qs.h.every((x) => x != null) && g.qs.a && g.qs.a.every((x) => x != null)).length;
  console.log("Quarter backfill: " + pulled + " leagues pulled, " + filled + " rows enriched, +" + newrows + " new rows; quarter-scored games now " + after + " (was " + before + "); quota left " + (rem.v != null ? rem.v : "unknown"));
})().catch((e) => { console.error("Quarter backfill failed: " + (e && e.message ? e.message : e)); process.exit(1); });
