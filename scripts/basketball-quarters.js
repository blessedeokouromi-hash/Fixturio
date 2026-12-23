// Basketball quarter-totals engine. The idea, Blessed's own: quarter and
// half totals are the softer market. Each team's scoring is profiled per
// quarter (points scored and conceded in Q1..Q4, from real finished games
// the collector already stores), the two profiles are put side by side, and
// each quarter's combined total is projected and compared with the league's
// typical quarter total. No new API calls: everything works from the stored
// results file, walk-forward, so a game is only graded with profiles built
// from games that finished before it. Nothing is invented: a quarter with a
// missing score is skipped, and every accuracy figure is published with its
// sample size and date range.
// Grading baseline note, stated on the page: the free API does not serve
// bookmaker quarter lines, so over/under is graded against the league's own
// historical quarter total at the time of the game, not against a market
// line. That is a real, checkable benchmark, but it is not a market line.
const fs = require("fs");
const RESULTS = process.env.RESULTS_FILE || "data/basketball-results.json";
const PICKS = process.env.PICKS_FILE || "data/basketball.json";
const OUT = process.env.QUARTERS_FILE || "data/basketball-quarters.json";
const K = 5;              // shrinkage games for team quarter means
const ROLL = 12;          // rolling window of quarter-games per team
const LEAGUE_MIN = 20;    // league quarter-games before it can be graded
const TEAM_MIN = 3;       // per-team quarter-games before it can be picked
const MARGIN = 0.30;      // pick threshold, in league quarter-sd units
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const r1 = (x) => (x == null ? null : +x.toFixed(1));
const r3 = (x) => (x == null ? null : +x.toFixed(3));
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const sd = (a) => { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1)); };

function teamQ() { return { n: 0, pf: [null, null, null, null], pa: [null, null, null, null], hist: [null, null, null, null].map(() => ({ pf: [], pa: [] })) }; }
function profT(t, q) { // shrunk mean for one quarter index q (0-based)
  const h = t.hist[q]; const n = h.pf.length;
  const pf = n ? h.pf.reduce((s, x) => s + x, 0) / n : null;
  const pa = n ? h.pa.reduce((s, x) => s + x, 0) / n : null;
  return { pf, pa, n };
}

(async () => {
  let store = null; try { store = JSON.parse(fs.readFileSync(RESULTS, "utf8")); } catch (e) {}
  const all = store && Array.isArray(store.games) ? store.games : [];
  const games = all.filter((g) => g && g.d && g.h && g.a && g.hs != null && g.as != null && g.qs && g.qs.h && g.qs.a
    && g.qs.h.every((x) => x != null) && g.qs.a.every((x) => x != null))
    .sort((x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : x.gid - y.gid));
  let picksFile = null; try { picksFile = JSON.parse(fs.readFileSync(PICKS, "utf8")); } catch (e) {}
  const rows = picksFile && Array.isArray(picksFile.m) ? picksFile.m : [];

  const L = {};
  const lgOf = (name) => (L[norm(name)] || (L[norm(name)] = { name, n: 0, qTot: [null, null, null, null].map(() => []), h1: [], teamQ: {}, teamN: {} }));
  const out = {
    generated: new Date().toISOString(), date: (picksFile && picksFile.date) || null,
    method: "Quarter-totals engine: each team's last finished games are profiled per quarter (points scored and conceded in Q1, Q2, Q3, Q4), the two profiles sit side by side in the table, and each quarter's combined total is projected from them and compared with the league's typical quarter total. A pick fires only when the projection clears the league baseline by a set margin; a quarter with no clear signal is left unpicked. Walk-forward: a game is graded with profiles built only from games that finished before it. The free data plan does not serve bookmaker quarter lines, so over/under is graded against the league's historical quarter total at that time, not against a market line.",
    validation: null, counts: {}, games: {}, qualified: 0, rejected: { thin_team_history: 0, league_too_small: 0 }
  };
  const val = { markets: {}, ft: { n: 0, mae: 0, within15: 0 }, byQ: [null, null, null, null].map(() => ({ n: 0, hits: 0 })) };
  const pickRow = (proj, base, sbase, nH, nA, nL) => {
    if (proj == null || base == null || sbase == null) return { pick: null, conf: null, diff: null };
    const d = (proj - base) / sbase;
    let pick = null, conf = null;
    if (nH >= TEAM_MIN && nA >= TEAM_MIN && nL >= LEAGUE_MIN) {
      if (d >= MARGIN) pick = "over"; else if (d <= -MARGIN) pick = "under";
      if (pick) conf = (nH >= 8 && nA >= 8 && nL >= 60 && Math.abs(d) >= 0.6) ? "medium" : "low";
    }
    return { pick, conf, diff: r3(d) };
  };

  for (const g of games) {
    const lg = lgOf(g.lg);
    const tH = lg.teamQ[norm(g.h)] || (lg.teamQ[norm(g.h)] = teamQ());
    const tA = lg.teamQ[norm(g.a)] || (lg.teamQ[norm(g.a)] = teamQ());
    const q = g.qs, hq = q.h, aq = q.a;
    if (lg.n >= LEAGUE_MIN && tH.n >= TEAM_MIN && tA.n >= TEAM_MIN) {
      // grade each quarter + first half, using only what existed before this game
      let anyRow = null;
      for (let i = 0; i < 4; i++) {
        const base = mean(lg.qTot[i]), sb = sd(lg.qTot[i]);
        const ph = profT(tH, i), pa = profT(tA, i);
        if (!sb || ph.pf == null || pa.pf == null) continue;
        const eh = (ph.pf + pa.pa) / 2, ea = (pa.pf + ph.pa) / 2;
        const proj = eh + ea;
        const actual = hq[i] + aq[i];
        const pk = pickRow(proj, base, sb, ph.n, pa.n, lg.n);
        if (pk.pick) {
          const m = (val.markets["q" + (i + 1)] = val.markets["q" + (i + 1)] || { n: 0, hits: 0 });
          m.n++; val.byQ[i].n++;
          const hit = (pk.pick === "over" && actual > base) || (pk.pick === "under" && actual < base);
          if (hit) { m.hits++; val.byQ[i].hits++; }
          if (!anyRow) anyRow = true;
        }
      }
      const b1 = mean(lg.h1), s1 = sd(lg.h1);
      const ph1 = profT(tH, 0), pa1 = profT(tA, 0), ph2 = profT(tH, 1), pa2 = profT(tA, 1);
      if (s1 && ph1.pf != null && pa1.pf != null && ph2.pf != null && pa2.pf != null) {
        const proj = ((ph1.pf + pa1.pa) / 2 + (ph2.pf + pa2.pa) / 2) + ((pa1.pf + ph1.pa) / 2 + (pa2.pf + ph2.pa) / 2);
        const actual = hq[0] + aq[0] + hq[1] + aq[1];
        const pk = pickRow(proj, b1, s1, Math.min(ph1.n, ph2.n), Math.min(pa1.n, pa2.n), lg.n);
        if (pk.pick) {
          const m = (val.markets.h1 = val.markets.h1 || { n: 0, hits: 0 });
          m.n++;
          if ((pk.pick === "over" && actual > b1) || (pk.pick === "under" && actual < b1)) m.hits++;
          anyRow = true;
        }
      }
      // full-game total projection error
      const fproj = [0, 1, 2, 3].map((i) => { const ph = profT(tH, i), pa = profT(tA, i); return (ph.pf != null && pa.pf != null) ? (ph.pf + pa.pa) / 2 + (pa.pf + ph.pa) / 2 : null; });
      if (fproj.every((x) => x != null)) {
        const ft = fproj.reduce((s, x) => s + x, 0);
        val.ft.n++; val.ft.mae += Math.abs(ft - (g.hs + g.as));
        if (Math.abs(ft - (g.hs + g.as)) <= 15) val.ft.within15++;
      }
    }
    // roll the game into the profiles AFTER grading it
    for (let i = 0; i < 4; i++) {
      tH.hist[i].pf.push(hq[i]); tH.hist[i].pa.push(aq[i]);
      tA.hist[i].pf.push(aq[i]); tA.hist[i].pa.push(hq[i]);
      if (tH.hist[i].pf.length > ROLL) { tH.hist[i].pf.shift(); tH.hist[i].pa.shift(); }
      if (tA.hist[i].pf.length > ROLL) { tA.hist[i].pf.shift(); tA.hist[i].pa.shift(); }
    }
    tH.n++; tA.n++; lg.n++;
    lg.qTot.forEach((arr, i) => { arr.push(hq[i] + aq[i]); if (arr.length > 400) arr.shift(); });
    lg.h1.push(hq[0] + aq[0] + hq[1] + aq[1]); if (lg.h1.length > 400) lg.h1.shift();
  }
  if (val.ft.n) out.validation = {
    from: games[0] ? games[0].d : null, to: games[games.length - 1] ? games[games.length - 1].d : null,
    quarter_games_stored: games.length,
    markets: Object.fromEntries(Object.entries(val.markets).map(([k, m]) => [k, { n: m.n, acc: m.n ? +(m.hits / m.n).toFixed(3) : null }])),
    full_game: { n: val.ft.n, mae: r1(val.ft.mae / val.ft.n), within15_share: +(val.ft.within15 / val.ft.n).toFixed(3) },
    note: "Walk-forward over every stored game with full quarter scores (quarter capture began 2026-12-17, so the sample starts small and grows one day at a time). Full-game total is the sum of the four quarter projections."
  };
  // today's games: projections + per-quarter table for the two teams
  for (const r of rows) {
    if (!r.game_id || /FT|AOT|OT|post/i.test(String(r.status || ""))) continue;
    const lg = lgOf(r.league);
    const tH = lg.teamQ[norm(r.h)], tA = lg.teamQ[norm(r.a)];
    const nH = tH ? tH.n : 0, nA = tA ? tA.n : 0;
    const rej = (!nH || !nA) ? "thin_team_history" : (lg.n < LEAGUE_MIN || nH < TEAM_MIN || nA < TEAM_MIN ? "thin_team_history" : null);
    if (rej) { out.rejected[rej] = (out.rejected[rej] || 0) + 1; continue; }
    const quarters = [], entries = [];
    for (let i = 0; i < 4; i++) {
      const base = mean(lg.qTot[i]), sb = sd(lg.qTot[i]);
      const ph = profT(tH, i), pa = profT(tA, i);
      if (!sb || ph.pf == null || pa.pf == null) { quarters.push(null); continue; }
      const proj = (ph.pf + pa.pa) / 2 + (pa.pf + ph.pa) / 2;
      const pk = pickRow(proj, base, sb, ph.n, pa.n, lg.n);
      quarters.push({ base: r1(base), proj: r1(proj), pick: pk.pick, confidence: pk.conf, diff_sd: pk.diff, home: { scored: r1(ph.pf), conceded: r1(pa.pa), n: ph.n }, away: { scored: r1(pa.pf), conceded: r1(ph.pa), n: pa.n } });
      if (pk.pick) entries.push({ q: "Q" + (i + 1), ...pk, proj: r1(proj), base: r1(base) });
    }
    if (!entries.length && !quarters.some((x) => x)) { out.rejected.thin_team_history = (out.rejected.thin_team_history || 0) + 1; continue; }
    out.qualified++;
    out.games[r.game_id] = {
      teams: { h: r.h, a: r.a, league: r.league },
      quarters, picks: entries,
      h1: (() => { const a = quarters[0], b = quarters[1]; if (!a || !b) return null; const base = mean(lg.h1), sb = sd(lg.h1); const proj = a.proj + b.proj; const pk = pickRow(proj, base, sb, Math.min(a.home.n, b.home.n), Math.min(a.away.n, b.away.n), lg.n); return { proj: r1(proj), base: r1(base), pick: pk.pick, confidence: pk.conf, diff_sd: pk.diff }; })()
    };
  }
  out.counts = { quarter_games_stored: games.length, qualified_today: out.qualified, rejected: out.rejected };
  fs.writeFileSync(OUT, JSON.stringify(out));
  const v = out.validation;
  console.log("quarter engine: quarter games " + games.length + ", graded markets " + JSON.stringify(out.validation && out.validation.markets) + ", today qualified " + out.qualified + " rejected " + JSON.stringify(out.rejected));
  if (v && v.full_game.n) console.log("quarter engine: full-game total MAE " + v.full_game.mae + " pts, within-15 share " + v.full_game.within15_share + " on " + v.full_game.n + " games");
})().catch((e) => { console.error("Basketball quarters failed: " + (e && e.message ? e.message : e)); process.exit(1); });
