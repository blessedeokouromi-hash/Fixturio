// Extra prediction markets for the Universal engine, model-only (no odds
// blending: the free plan returns no odds for these markets).
// Built from two honest sources only:
//   1. teamdata.json  - half-time and full-time results on file (43 days,
//      ~4.9k rows with half-time scores) for the half-based markets.
//   2. data/store-stats-hly.json - per-team match totals banked nightly from
//      Highlightly match statistics (shots, shots on target, corners, cards).
// Every market carries `n`, the number of real matches it rests on. Where the
// sample is too small the market is left out entirely - never invented.
// Team estimates shrink toward their league average (K=6, the engine's rule
// for thin samples) so one match never produces a wild number.
const fs = require("fs");

const LEAGUE_K = 20;      // half-time rows a league needs before its rates are used
const TEAM_K = 5;         // rows a team needs before its own rates lead
const LEAGUE_ROW = 6;     // shrink weight toward the league rate
const STAT_MIN = 3;       // banked stat matches a team needs
const STAT_LEAGUE_MIN = 10;

function norm(s) { return String(s || "").toLowerCase().replace(/[^a-z]/g, ""); }
function fact(k) { let f = 1; for (let i = 2; i <= k; i++) f *= i; return f; }
function poisPAtMost(lam, k) { let p = Math.exp(-lam), s = p; for (let i = 1; i <= k; i++) { p *= lam / i; s += p; } return s; }
function poisOver(lam, line) { return 1 - poisPAtMost(lam, Math.floor(line)); }
function shrunk(teamVal, teamN, baseVal, baseN) {
  if (teamN >= TEAM_K) return teamVal;
  if (baseN >= LEAGUE_ROW) return (teamVal * teamN + baseVal * LEAGUE_ROW) / (teamN + LEAGUE_ROW);
  return teamN ? teamVal : baseVal;
}

function load() {
  const out = { days: [], stats: [] };
  try {
    const td = JSON.parse(fs.readFileSync("teamdata.json", "utf8"));
    for (const d of Object.keys(td.days || {})) for (const r of td.days[d] || []) {
      if (Array.isArray(r) && r.length >= 7 && r[3] != null && r[4] != null) out.days.push(r);
    }
  } catch (e) {}
  try {
    const ss = JSON.parse(fs.readFileSync("data/store-stats-hly.json", "utf8"));
    out.stats = Object.values(ss.matches || {});
  } catch (e) {}
  return out;
}

// teamdata rows look like [leagueKey, home, away, ftH, ftA, htH, htA].
function halvesIndex(rows) {
  const idx = { byLeague: {}, byTeam: {} };
  for (const r of rows) {
    const htOk = r[5] != null && r[6] != null;
    const lg = norm(r[0]);
    const L = idx.byLeague[lg] || (idx.byLeague[lg] = { n: 0, nHt: 0, g1: 0, g2: 0, hw1: 0, aw1: 0, hw2: 0, aw2: 0 });
    L.n++;
    if (htOk) {
      L.nHt++;
      const g1 = (r[5] || 0) + (r[6] || 0);
      const g2 = Math.max(0, (r[3] - r[5]) + (r[4] - r[6]));
      L.g1 += g1; L.g2 += g2;
      if (r[5] > r[6]) L.hw1++; else if (r[6] > r[5]) L.aw1++;
      const h2m = r[3] - r[5], a2m = r[4] - r[6];
      if (h2m > a2m) L.hw2++; else if (a2m > h2m) L.aw2++;
    }
    for (const side of [[r[1], true], [r[2], false]]) {
      const t = norm(side[0]);
      const T = idx.byTeam[t] || (idx.byTeam[t] = { n: 0, nHt: 0, win1: 0, win2: 0, up: 0, upN: 0 });
      T.n++;
      const my = side[1] ? r[5] : r[6], opp = side[1] ? r[6] : r[5];
      const myFt = side[1] ? r[3] : r[4], oppFt = side[1] ? r[4] : r[3];
      const won = myFt > oppFt;
      // 1 Up proxy: led by at least one goal at some stage. Certain when the
      // team led at the break or won the match. A brief lead given back
      // inside a drawn or lost match is invisible in these records, so the
      // estimate reads slightly low and the page says so.
      const led = htOk ? (my > opp || won) : won;
      T.upN++;
      if (led) T.up++;
      if (htOk) {
        T.nHt++;
        if (my > opp) T.win1++;
        if (myFt - my > oppFt - opp) T.win2++;
      }
    }
  }
  return idx;
}

function statsIndex(rows) {
  const idx = { byTeam: {}, league: {}, all: { n: 0, shots: 0, sot: 0, corners: 0, yellow: 0 } };
  const bump = (o, mine) => {
    o.n++;
    if (mine.shots != null) o.shots += mine.shots;
    if (mine.sot != null) o.sot += mine.sot;
    if (mine.corners != null) o.corners += mine.corners;
    if (mine.yellow != null) o.yellow += mine.yellow;
  };
  for (const m of rows) {
    if (!m || !m.ht || !m.at) continue;
    const lg = norm(m.league);
    for (const [name, mine] of [[m.home, m.ht], [m.away, m.at]]) {
      const t = norm(name);
      if (!idx.byTeam[t]) idx.byTeam[t] = { n: 0, shots: 0, sot: 0, corners: 0, yellow: 0 };
      if (!idx.league[lg]) idx.league[lg] = { n: 0, shots: 0, sot: 0, corners: 0, yellow: 0 };
      bump(idx.byTeam[t], mine); bump(idx.league[lg], mine); bump(idx.all, mine);
    }
  }
  return idx;
}

function line(a, lo) { return Math.max(lo, Math.floor(a)) + 0.5; }

function compute(home, away, league) {
  const out = [];
  const add = (market, prob, n, note) => {
    if (prob == null || !Number.isFinite(prob) || prob <= 0.02 || prob >= 0.995) return;
    out.push({ market, kind: "single", prob, skip: false, n: n || null, note: note || null, tag: "extra" });
  };
  const idx = module.exports._idx, si = module.exports._si;
  if (!idx || !si) return out;
  const L = idx.byLeague[norm(league)];
  const lh = { name: home, t: idx.byTeam[norm(home)] };
  const la = { name: away, t: idx.byTeam[norm(away)] };

  // ---- half-based markets (need a real halves history for this league) ----
  if (L && L.nHt >= LEAGUE_K) {
    const m1 = L.g1 / L.nHt, m2 = L.g2 / L.nHt;
    let p1 = 0, p2 = 0, pe = 0;
    for (let i = 0; i <= 12; i++) for (let j = 0; j <= 12; j++) {
      const p = Math.exp(-m1 - m2) * Math.pow(m1, i) / fact(i) * Math.pow(m2, j) / fact(j);
      if (i > j) p1 += p; else if (j > i) p2 += p; else pe += p;
    }
    add("First half to score more goals", p1, L.nHt);
    add("Second half to score more goals", p2, L.nHt);
    add("Equal goals in both halves", pe, L.nHt);
    add("Second half over 1.5 goals", poisOver(m2, 1.5), L.nHt);
    add("Second half under 1.5 goals", 1 - poisOver(m2, 1.5), L.nHt);
    for (const s of [lh, la]) {
      if (!s.t || s.t.nHt < TEAM_K) continue;
      const base1 = s.name === home ? L.hw1 / L.nHt : L.aw1 / L.nHt;
      const base2 = s.name === home ? L.hw2 / L.nHt : L.aw2 / L.nHt;
      const p1w = shrunk(s.t.win1 / s.t.nHt, s.t.nHt, base1, L.nHt);
      const p2w = shrunk(s.t.win2 / s.t.nHt, s.t.nHt, base2, L.nHt);
      add(s.name + " to win either half", 1 - (1 - p1w) * (1 - p2w), s.t.nHt, "estimated from half-time and full-time records");
      const pUp = shrunk(s.t.up / s.t.upN, s.t.upN, base1 + (base2), LEAGUE_ROW);
      add(s.name + " to lead by 1+ goal at any time (1 Up)", pUp, s.t.upN, "brief leads that were given back are not in these records, so it reads slightly low");
    }
  }

  // ---- team stats markets (shots, shots on target, corners, cards) ----
  for (const s of [lh, la]) {
    const T = si.byTeam[norm(s.name)];
    if (!T || T.n < STAT_MIN) continue;
    let base = si.league[norm(league)];
    let baseName = "league";
    if (!base || base.n < STAT_LEAGUE_MIN) { base = si.all; baseName = "all banked matches"; }
    if (!base || base.n < STAT_LEAGUE_MIN) continue;
    const avg = (a, b) => shrunk(a / T.n, T.n, b / base.n, base.n);
    const shots = avg(T.shots, base.shots), sot = avg(T.sot, base.sot),
          corners = avg(T.corners, base.corners), yellow = avg(T.yellow, base.yellow);
    const note = "averaged over " + T.n + " banked matches, shrunken toward the " + baseName + " average";
    const sl = line(shots, 4.5), tl = line(sot, 1.5), cl = line(corners, 2.5), yl = line(yellow, 0.5);
    add(s.name + " over " + sl + " shots", poisOver(shots, sl), T.n, note);
    add(s.name + " under " + (sl + 3) + " shots", 1 - poisOver(shots, sl + 3), T.n, note);
    add(s.name + " over " + tl + " shots on target", poisOver(sot, tl), T.n, note);
    add(s.name + " under " + (tl + 2) + " shots on target", 1 - poisOver(sot, tl + 2), T.n, note);
    add(s.name + " over " + cl + " corners", poisOver(corners, cl), T.n, note);
    add(s.name + " under " + (cl + 3) + " corners", 1 - poisOver(corners, cl + 3), T.n, note);
    add(s.name + " over " + yl + " cards", poisOver(yellow, yl), T.n, note);
  }
  return out;
}

// League-specific share of full-time goals that arrive in the first half,
// from real half-time records; the engine grid used a flat 45% before.
function leagueShare(league, fallback) {
  const idx = module.exports._idx;
  const L = idx && idx.byLeague[norm(league)];
  if (!L || L.nHt < LEAGUE_K) return fallback == null ? 0.45 : fallback;
  const tot = L.g1 + L.g2;
  return tot > 0 ? Math.min(0.55, Math.max(0.35, L.g1 / tot)) : 0.45;
}

module.exports = { load, halvesIndex, statsIndex, compute, leagueShare,
  _set: (idx, si) => { module.exports._idx = idx; module.exports._si = si; } };
