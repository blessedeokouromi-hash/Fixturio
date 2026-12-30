// Turns data/store-stats.json (per-match team stats from api-sports and
// BigBalls) into data/team-stats.json: per-team and per-league aggregates
// built ONLY from matches actually in the store. Every figure carries its
// sample size; a team with 2 matches shows n=2, never a invented average.
const fs = require("fs");
const FILE = "data/store-stats.json";
const OUT = "data/team-stats.json";
const KEYS = ["corners", "yellow", "red", "shots", "shots_on", "poss", "fouls"];
const H = { corners: "corners_h", yellow: "yellow_h", red: "red_h", shots: "shots_h", shots_on: "shots_on_h", poss: "poss_h", fouls: "fouls_h" };
const A = { corners: "corners_a", yellow: "yellow_a", red: "red_a", shots: "shots_a", shots_on: "shots_on_a", poss: "poss_a", fouls: "fouls_a" };
function mean(list) {
  if (!list.length) return null;
  return Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 100) / 100;
}
(async () => {
  let store = {};
  try { store = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) { console.log("store unreadable"); process.exit(0); }
  const teams = {};   // league|team -> { league, matches: [{date, opp, at_home, vals:{stat}}...] }
  const leagues = {}; // league -> stat -> [values]
  let used = 0;
  for (const k of Object.keys(store)) {
    const m = store[k];
    if (!m || !m.home || !m.away || !m.league) continue;
    const league = String(m.league).split(" / ")[0].trim();
    const date = String(m.date || "").slice(0, 10);
    const valsH = {}, valsA = {};
    let any = false;
    for (const s of KEYS) {
      const hv = m[H[s]], av = m[A[s]];
      if (hv != null) { valsH[s] = hv; any = true; }
      if (av != null) { valsA[s] = av; any = true; }
    }
    if (!any) continue;
    used++;
    for (const side of [[m.home, true, valsH], [m.away, false, valsA]]) {
      const [name, atHome, vals] = side;
      const tk = league + "|" + name;
      if (!teams[tk]) teams[tk] = { league, team: name, matches: [] };
      teams[tk].matches.push({ date, opp: atHome ? m.away : m.home, at_home: atHome, vals });
      if (!leagues[league]) leagues[league] = {};
      for (const s of Object.keys(vals)) {
        (leagues[league][s] = leagues[league][s] || []).push(vals[s]);
      }
    }
  }
  const out = { generated: new Date().toISOString(), matches_used: used, teams: {}, leagues: {} };
  for (const tk of Object.keys(teams)) {
    const t = teams[tk];
    t.matches.sort((a, b) => (a.date < b.date ? 1 : -1));
    const recent = t.matches.slice(0, 5);
    const stats = {};
    for (const s of KEYS) {
      const all = t.matches.map((mm) => mm.vals[s]).filter((v) => v != null);
      const last5 = recent.map((mm) => mm.vals[s]).filter((v) => v != null);
      const home = t.matches.filter((mm) => mm.at_home).map((mm) => mm.vals[s]).filter((v) => v != null);
      const away = t.matches.filter((mm) => !mm.at_home).map((mm) => mm.vals[s]).filter((v) => v != null);
      if (!all.length) continue;
      stats[s] = { n: all.length, avg: mean(all), last5_n: last5.length, last5_avg: mean(last5), home_n: home.length, home_avg: mean(home), away_n: away.length, away_avg: mean(away) };
    }
    out.teams[tk] = { league: t.league, team: t.team, played: t.matches.length, last5_dates: recent.map((mm) => mm.date), stats };
  }
  for (const lg of Object.keys(leagues)) {
    out.leagues[lg] = {};
    for (const s of KEYS) {
      const v = (leagues[lg][s] || []);
      if (v.length) out.leagues[lg][s] = { n: v.length, avg: mean(v) };
    }
  }
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log("team-stats: " + used + " matches, " + Object.keys(out.teams).length + " teams across " + Object.keys(out.leagues).length + " leagues");
})();
