// Player match-statistics collector for Fixturio, backed by Highlightly.
// For finished matches (yesterday and today) it reads the per-player box
// score and banks each player's line (shots, shots on target, cards, goals,
// assists, rating, minutes) into data/store-player.json.
// Highlightly free plan: 100 requests/day shared with the highlights job
// (which spends 8-10). This job spends 1 match-list call per date plus 1
// box-score call per not-yet-stored match, capped per run (PLAYER_CAP).
// Nothing is invented: a match whose box score comes back empty is skipped
// and left for a later run, never filled with placeholders.
const fs = require("fs");
const KEY = process.env.HIGHLIGHTLY_KEY;
if (!KEY) { console.error("HIGHLIGHTLY_KEY not set"); process.exit(0); }
const BASE = "https://soccer.highlightly.net";
const H = { "x-rapidapi-key": KEY };
const FILE = "data/store-player.json";
const SFILE = "data/store-stats-hly.json";
const CAP = Number(process.env.PLAYER_CAP || 12);
const STATS_BACKFILL = Number(process.env.STATS_BACKFILL || 10); // old matches back-filled per run
const LEAGUE_BONUS = /premier league|la liga|primera divisi|serie a|bundesliga|ligue 1|champions league|championship|eredivisie|primeira liga|s.Operators rg|mls|s.uper lig|jupiler|scottish premiership|liga mx|brasileir/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(path) {
  const r = await fetch(BASE + path, { headers: H, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error("highlightly " + r.status + " " + path);
  await sleep(400);
  return r.json();
}
function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z]/g, ""); }
(async () => {
  let store = {};
  try { store = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) {}
  if (!store.matches) store.matches = {};
  if (!store.players) store.players = {};
  let engineTeams = new Set();
  try {
    const td = JSON.parse(fs.readFileSync("teamdata.json", "utf8"));
    const days = Object.keys(td.days || {}).sort().slice(-14);
    for (const d of days) for (const r of td.days[d]) { engineTeams.add(norm(r[1])); engineTeams.add(norm(r[2])); }
  } catch (e) {}
  let listCalls = 0, boxCalls = 0, banked = 0, empty = 0, failed = 0, statsCalls = 0, statted = 0, statsFailed = 0;
  function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
  let sstore = { generated: null, matches: {} };
  try { sstore = JSON.parse(fs.readFileSync(SFILE, "utf8")); } catch (e) {}
  if (!sstore.matches) sstore.matches = {};
  const dates = [new Date(Date.now() - 86400000).toISOString().slice(0, 10), new Date().toISOString().slice(0, 10)];
  const cands = [];
  for (const d of dates) {
    try {
      let rows = [];
      for (let off = 0; off < 200; off += 100) {
        const j = await get("/matches?date=" + d + "&limit=100&offset=" + off);
        listCalls++;
        const part = (j && j.data) || [];
        rows.push(...part);
        if (part.length < 100) break;
      }
      for (const x of rows) {
        const state = (x.state && x.state.description) || "";
        if (!/finish/i.test(String(state))) continue;
        const lg = (x.league && (x.league.name || x.league)) || "";
        let score = 0;
        if (LEAGUE_BONUS.test(lg)) score += 3;
        if (engineTeams.has(norm(x.homeTeam && x.homeTeam.name)) && engineTeams.has(norm(x.awayTeam && x.awayTeam.name))) score += 5;
        cands.push({ d, x, lg, score });
      }
    } catch (e) { failed++; console.log("list failed " + d + ": " + e.message); }
  }
  cands.sort((a, b) => b.score - a.score);
  for (const c of cands) {
    if (boxCalls >= CAP) break;
    const mid = String(c.x.id);
    if (store.matches[mid]) continue;
    boxCalls++;
    let arr = [];
    try { arr = (await get("/box-score/" + mid)) || []; if (!Array.isArray(arr)) arr = (arr && arr.data) || []; } catch (e) { failed++; continue; }
    if (!arr.length) { empty++; continue; }
    for (const side of arr) {
      const teamName = (side.team && side.team.name) || "";
      const isHome = norm(teamName) === norm(c.x.homeTeam && c.x.homeTeam.name);
      for (const p of side.players || []) {
        const s = p.statistics || {};
        const rec = {
          matchId: mid, date: c.d, league: c.lg,
          team: teamName, opp: isHome ? c.x.awayTeam.name : c.x.homeTeam.name, at_home: isHome,
          playerId: p.id, name: p.name, pos: p.position || "", min: p.minutesPlayed ?? null,
          rating: p.matchRating != null ? parseFloat(p.matchRating) : null,
          shots: s.shotsTotal ?? null, sot: s.shotsOnTarget ?? null, soff: s.shotsOffTarget ?? null,
          yellow: s.cardsYellow ?? null, red: s.cardsRed ?? null,
          goals: s.goalsScored ?? null, assists: s.assists ?? null,
          passes: s.passesTotal ?? null, passes_key: s.passesKey ?? null,
          duels: s.duelsTotal ?? null, tackles: s.tacklesTotal ?? null,
          src: "hly", t: new Date().toISOString()
        };
        store.players[mid + "|" + p.id] = rec;
      }
      store.matches[mid] = { date: c.d, league: c.lg, home: c.x.homeTeam.name, away: c.x.awayTeam.name, t: new Date().toISOString() };
    }
    banked++;
    // Team-level totals for the new markets (shots, shots on target,
    // corners, cards, xG). One extra request per match; when it fails
    // the match simply stays without team stats, never guessed.
    statsCalls++;
    try {
      const st = await get("/statistics/" + mid);
      const arr2 = Array.isArray(st) ? st : ((st && st.data) || []);
      const tot = {};
      for (const side of arr2) {
        const tn = (side.team && side.team.name) || "";
        const v = {};
        for (const item of side.statistics || []) v[String(item.displayName || "").toLowerCase()] = item.value;
        const sot = num(v["shots on target"]), soff = num(v["shots off target"]), blk = num(v["blocked shots"]);
        tot[norm(tn)] = {
          shots: sot != null || soff != null || blk != null ? (sot || 0) + (soff || 0) + (blk || 0) : null,
          sot, corners: num(v["corners"]),
          yellow: num(v["yellow cards"]), red: num(v["red cards"]),
          xg: num(v["expected goals"]), poss: num(v["possession"]), fouls: num(v["fouls"])
        };
      }
      if (Object.keys(tot).length) {
        sstore.matches[mid] = { date: c.d, league: c.lg, home: c.x.homeTeam.name, away: c.x.awayTeam.name,
          ht: tot[norm(c.x.homeTeam && c.x.homeTeam.name)] || null,
          at: tot[norm(c.x.awayTeam && c.x.awayTeam.name)] || null, src: "hly", t: new Date().toISOString() };
        statted++;
      }
    } catch (e) { statsFailed++; }

  }
  // Back-fill: matches banked before the team-stats feature exist in the
  // player store but have no team totals yet; top up a few per run.
  const pending = Object.keys(store.matches).filter((k) => !sstore.matches[k]).slice(0, STATS_BACKFILL);
  for (const mid of pending) {
    if (statsCalls >= CAP + STATS_BACKFILL) break;
    const meta = store.matches[mid];
    statsCalls++;
    try {
      const st = await get("/statistics/" + mid);
      const arr2 = Array.isArray(st) ? st : ((st && st.data) || []);
      const tot = {};
      for (const side of arr2) {
        const tn = (side.team && side.team.name) || "";
        const v = {};
        for (const item of side.statistics || []) v[String(item.displayName || "").toLowerCase()] = item.value;
        const sot = num(v["shots on target"]), soff = num(v["shots off target"]), blk = num(v["blocked shots"]);
        tot[norm(tn)] = {
          shots: sot != null || soff != null || blk != null ? (sot || 0) + (soff || 0) + (blk || 0) : null,
          sot, corners: num(v["corners"]),
          yellow: num(v["yellow cards"]), red: num(v["red cards"]),
          xg: num(v["expected goals"]), poss: num(v["possession"]), fouls: num(v["fouls"])
        };
      }
      if (Object.keys(tot).length) {
        sstore.matches[mid] = { date: meta.date, league: meta.league, home: meta.home, away: meta.away,
          ht: tot[norm(meta.home)] || null, at: tot[norm(meta.away)] || null, src: "hly", t: new Date().toISOString() };
        statted++;
      }
    } catch (e) { statsFailed++; }
  }
  sstore.generated = new Date().toISOString();
  fs.writeFileSync(SFILE, JSON.stringify(sstore));
  fs.writeFileSync(FILE, JSON.stringify(store));
  console.log("player stats: " + banked + " matches banked (" + boxCalls + " box-score calls, " + statsCalls + " team-stats calls, " + listCalls + " list calls), empty box scores " + empty + ", failed " + failed + ", team stats banked " + statted + " (failed " + statsFailed + "); stores hold " + Object.keys(store.matches).length + " matches / " + Object.keys(store.players).length + " player lines / " + Object.keys(sstore.matches).length + " team-stat matches");
})();
