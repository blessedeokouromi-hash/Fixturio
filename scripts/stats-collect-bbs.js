// Team match statistics collector for Fixturio, backed by BigBalls.
// Pulls per-match team stats (corners, cards, shots, shots on target,
// possession, fouls) for FINISHED matches in BigBalls' covered leagues
// (top-5 Europe, MLS, UCL) and stores them in data/store-stats.json in the
// SAME schema as the older api-sports collector, so one store feeds every
// stats feature. BigBalls free plan: 2,000 requests/day; this job spends
// one day-slice call per date plus one call per not-yet-stored finished
// match, capped per run. A stat is written only when the provider returned
// it; nothing is invented, and matches BigBalls does not cover simply
// never enter the store.
const fs = require("fs");
const KEY = process.env.BIGBALLS_KEY;
if (!KEY) { console.error("BIGBALLS_KEY not set"); process.exit(0); }
const BASE = "https://api.bigballsdata.com/v1";
const FILE = "data/store-stats.json";
const DAYS = Number(process.env.STATS_DAYS || 14);
const CAP = Number(process.env.STATS_CAP || 60);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SHORT = { scheduled: "NS", first_half: "1H", halftime: "HT", second_half: "2H", finished: "FT", full_time: "FT", finished_aet: "AET", finished_pen: "PEN", postponed: "PST", cancelled: "CANC", canceled: "CANC" };
const DONE = new Set(["FT", "AET", "PEN"]);
function shortStatus(s) {
  const k = String(s || "").toLowerCase().replace(/[\s-]+/g, "_");
  if (SHORT[k]) return SHORT[k];
  if (k.indexOf("finish") >= 0 || k.indexOf("full_time") >= 0) return "FT";
  return String(s || "").toUpperCase();
}
function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z]/g, ""); }
function num(v) {
  if (v == null || v === "") return null;
  const n = parseFloat(String(v).replace(/[^0-9.]/g, ""));
  return isNaN(n) ? null : n;
}
async function call(path) {
  const r = await fetch(BASE + path, { headers: { Authorization: "Bearer " + KEY }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error("bigballs " + r.status + " " + path);
  await sleep(350);
  return r.json();
}
const STATS = [
  ["corners", "corners"], ["yellow", "yellow_cards"], ["red", "red_cards"],
  ["shots", "shots"], ["shots_on", "shots_on_target"], ["poss", "possession"], ["fouls", "fouls"]
];
function side(obj) {
  const o = {};
  for (const [out, key] of STATS) { const v = num(obj && obj[key]); if (v != null) o[out] = v; }
  return o;
}
(async () => {
  let store = {};
  try { store = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) {}
  // Secondary index so a match already banked from api-sports is not
  // double-counted in the per-team engine.
  const seen = new Set();
  for (const k of Object.keys(store)) {
    const e = store[k];
    if (e && e.home && e.away && e.date) seen.add(norm(e.home) + "|" + norm(e.away) + "|" + String(e.date).slice(0, 10));
  }
  let sliceCalls = 0, statCalls = 0, added = 0, skipDup = 0, noStats = 0, failed = 0;
  const today = new Date().toISOString().slice(0, 10);
  for (let back = 1; back <= DAYS && statCalls < CAP; back++) {
    const d = new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
    let rows = [];
    try { rows = ((await call("/matches?sport=football&date=" + d)).data) || []; sliceCalls++; } catch (e) {
      try { rows = ((await call("/stored/matches?sport=football&date=" + d)).data) || []; sliceCalls++; } catch (e2) { failed++; console.log(d, "slice failed:", e2.message); continue; }
    }
    const done = rows.filter((m) => DONE.has(shortStatus(m.status)) && m.home && m.away && m.id);
    let got = 0;
    for (const m of done) {
      if (statCalls >= CAP) break;
      const key = norm(m.home.name) + "|" + norm(m.away.name) + "|" + d;
      if (seen.has(key)) { skipDup++; continue; }
      statCalls++;
      let st = null;
      try { st = (await call("/matches/" + m.id + "/statistics")).data; } catch (e) { failed++; continue; }
      const h = side(st && st.home), a = side(st && st.away);
      if (!Object.keys(h).length && !Object.keys(a).length) { noStats++; continue; }
      const e = {
        date: m.kickoff_utc || d, league: m.league || "",
        home: m.home.name, away: m.away.name,
        corners_h: h.corners ?? null, corners_a: a.corners ?? null,
        yellow_h: h.yellow ?? null, yellow_a: a.yellow ?? null,
        red_h: h.red ?? null, red_a: a.red ?? null,
        shots_h: h.shots ?? null, shots_a: a.shots ?? null,
        shots_on_h: h.shots_on ?? null, shots_on_a: a.shots_on ?? null,
        poss_h: h.poss ?? null, poss_a: a.poss ?? null,
        fouls_h: h.fouls ?? null, fouls_a: a.fouls ?? null,
        src: "bb", t: new Date().toISOString()
      };
      store["bb:" + m.id] = e;
      seen.add(key);
      added++; got++;
    }
    console.log(d + ": slice rows " + rows.length + ", finished " + done.length + ", banked " + got);
  }
  fs.writeFileSync(FILE, JSON.stringify(store));
  console.log("collected " + added + " new matches (" + statCalls + " stats calls, " + sliceCalls + " day slices), dups skipped " + skipDup + ", no stats yet " + noStats + ", failed " + failed + ", store now " + Object.keys(store).length + " matches");
})();
