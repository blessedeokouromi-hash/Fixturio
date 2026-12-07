// Universal Prediction Engine (stage U1 of the platform upgrade).
// One statistical engine for every competition in teamdata.json: per-league
// baselines, team attack/defence with shrinkage, Dixon-Coles score model
// (rho=-0.05), multi-market probabilities, best-market selection, automatic
// match rejection, chronological walk-forward backtest with Brier score, log
// loss and calibration. Zero API calls. Lower-league specialist protections
// are built in (reserve-team flag, stronger shrinkage for thin samples); the
// LLIE module remains the lower-league layer on top.
// Writes data/universal-preds.json (keyed by fixture id), data/universal-validation.json,
// appends data/universal-audit.json. Usage: node scripts/universal.js
const fs = require("fs");
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const RHO = -0.05, MAXG = 10;

const isReserve = n => /^jong/.test(n) || /ii$/.test(n) || /u(19|20|21|22|23)$/.test(n) || /reserves?$/.test(n);

function pois(l, k) { let p = Math.exp(-l) * Math.pow(l, k); for (let i = 2; i <= k; i++) p /= i; return p; }
function matrix(lh, la) { const m = []; let tot = 0;
  for (let x = 0; x <= MAXG; x++) { m.push([]); for (let y = 0; y <= MAXG; y++) {
    let p = pois(lh, x) * pois(la, y);
    if (x === 0 && y === 0) p *= 1 - lh * la * RHO; else if (x === 0 && y === 1) p *= 1 + lh * RHO;
    else if (x === 1 && y === 0) p *= 1 + la * RHO; else if (x === 1 && y === 1) p *= 1 - RHO;
    p = Math.max(p, 1e-12); m[x].push(p); tot += p; } }
  for (let x = 0; x <= MAXG; x++) for (let y = 0; y <= MAXG; y++) m[x][y] /= tot; return m; }

function probs(m) {
  let h=0,d=0,a=0,b=0;
  const tot = {};
  for (let x=0;x<=MAXG;x++) for (let y=0;y<=MAXG;y++) { const p=m[x][y];
    if (x>y) h+=p; else if (x===y) d+=p; else a+=p;
    if (x>0&&y>0) b+=p;
    const g=x+y; tot[g]=(tot[g]||0)+p; }
  const line = t => { let s=0; for (const g in tot) if (+g>t) s+=tot[g]; return s; };
  const o15=line(1.5), o25=line(2.5), o35=line(3.5);
  return { pH:h, pD:d, pA:a, pO15:o15, pU15:1-o15, pO25:o25, pU25:1-o25, pO35:o35, pU35:1-o35,
    pBttsY:b, pBttsN:1-b, pDC1X:h+d, pDC12:h+a, pDCX2:d+a };
}

// state = per-league running tallies; fit() derives ratings from it
function newState() { return { n: 0, hg: 0, ag: 0, T: {} }; }
function addMatch(st, h, a, hs, as) {
  st.n++; st.hg += hs; st.ag += as;
  for (const [nm, gf, ga] of [[h, hs, as], [a, as, hs]]) {
    const t = st.T[norm(nm)] || (st.T[norm(nm)] = { n: 0, gf: 0, ga: 0 });
    t.n++; t.gf += gf; t.ga += ga;
  }
}
function kFor(t) { if (!t) return 6; return isReserve(norm(t.name||"")) ? 8 : (t.n < 3 ? 6 : (t.n < 5 ? 5 : 3)); }
function ratings(st) {
  const avgGoals = st.n ? (st.hg + st.ag) / st.n : null;
  const avgHome = st.n ? st.hg / st.n : null, avgAway = st.n ? st.ag / st.n : null;
  const base = avgGoals ? avgGoals / 2 : null;
  const R = {};
  for (const k in st.T) { const t = st.T[k], w = t.n / (t.n + kFor(t));
    R[k] = { att: base ? 1 + w * ((t.gf / t.n) / base - 1) : 1, def: base ? 1 + w * ((t.ga / t.n) / base - 1) : 1, n: t.n, name: k }; }
  return { avgGoals, avgHome, avgAway, R };
}
function lambdas(st, hN, aN) {
  const r = ratings(st);
  if (!r.avgHome) return null;
  const th = r.R[hN], ta = r.R[aN];
  if (!th || !ta) return null;
  const wH = th.n / (th.n + kFor(th)), wA = ta.n / (ta.n + kFor(ta));
  const lh = Math.min(4.5, Math.max(0.2, r.avgHome * th.att * ta.def));
  const la = Math.min(4.5, Math.max(0.2, r.avgAway * ta.att * th.def));
  return { lh, la, thN: th.n, taN: ta.n, avgGoals: r.avgGoals, avgHome: r.avgHome, avgAway: r.avgAway };
}

const MARKETS = ["1X2","O1.5","O2.5","U2.5","U3.5","BTTS"];
const THRESH = { "1X2": 0.55, "DC1X": 0.70, "DC12": 0.70, "DCX2": 0.70, "O1.5": 0.60, "O2.5": 0.60, "U2.5": 0.60, "U3.5": 0.60, "BTTS": 0.60 }; // DC keyed per selection: candidates carry DC1X/DC12/DCX2, the old "DC" key never matched so double chance could never publish

(async () => {
  const td = JSON.parse(fs.readFileSync("teamdata.json", "utf8"));
  const all = JSON.parse(fs.readFileSync(fs.existsSync("all.json") ? "all.json" : "data/all.json", "utf8"));
  const dates = Object.keys(td.days).sort();
  const storeDays = dates.length, storeLast = dates[dates.length - 1];
  const staleDays = Math.max(0, Math.round((new Date(all.date + "T00:00:00Z") - new Date(storeLast + "T00:00:00Z")) / 864e5));
  const stale = staleDays > 10;

  // per-league state
  const L = {};
  for (const d of dates) for (const m of td.days[d]) { const slug = m[0]; (L[slug] = L[slug] || newState()); }
  // LLIE identity integration: slugs the LLIE registry flags as shared names
  // across countries/tiers are split into connected components of teams; every
  // component with enough stored matches (MINC) keeps its own state, so two
  // countries sharing one league name are modelled separately. Matches whose
  // two teams do not sit in the same qualifying branch are excluded entirely.
  const reg = (() => { try { return JSON.parse(fs.readFileSync("data/llie-competitions.json", "utf8")); } catch (e) { return null; } })();
  const comps0 = reg ? (reg.competitions || reg.comps || []) : [];
  const colliding = new Set();
  for (const c of comps0) if (c.collision) ((c.kickoff_slugs) || []).forEach(s => colliding.add(norm(s)));
  const keptTeam = {}; // slug -> { team -> stateKey } for qualifying branches
  const branchCount = {};
  let identityExcluded = 0;
  const MINC = 20; // a branch needs this many stored matches to earn its own model
  for (const slug of colliding) {
    const ms = [];
    for (const d of dates) for (const m of td.days[d]) if (m[0] === slug) ms.push(m);
    if (ms.length < 8) continue;
    const par = {}; const find = x => par[x] === x ? x : (par[x] = find(par[x]));
    const uni = (x, y) => { x = find(x); y = find(y); if (x !== y) par[y] = x; };
    for (const m of ms) { const h = norm(m[1]), a = norm(m[2]); if (!(h in par)) par[h] = h; if (!(a in par)) par[a] = a; uni(h, a); }
    const members = {};
    for (const t in par) { const r = find(t); (members[r] = members[r] || []).push(t); }
    const compOf = {};
    let idx = 0;
    for (const r in members) {
      const keep = new Set(members[r]);
      let cnt = 0; for (const m of ms) if (keep.has(norm(m[1])) && keep.has(norm(m[2]))) cnt++;
      if (cnt >= MINC) { const key = slug + "#" + idx; for (const t of keep) compOf[t] = key; if (!(key in L)) L[key] = newState(); idx++; }
    }
    if (idx) { keptTeam[slug] = compOf; branchCount[slug] = idx; }
    for (const m of ms) { const kH = compOf[norm(m[1])], kA = compOf[norm(m[2])]; if (!kH || kH !== kA) identityExcluded++; }
  }
  // a fixture or stored match belongs to the branch containing BOTH teams
  const stateKey = (slug, h, a) => {
    const co = keptTeam[slug];
    if (!co) return L[slug] ? slug : null;
    const kH = co[norm(h)], kA = co[norm(a)];
    return kH && kH === kA ? kH : null;
  };
  const valByLeague = {}, valOverall = {};
  const valRows = []; // per-pick validation rows (threshold evidence, spec Phase 2) // per market: {n, hits, brier, ll, cal:[bins]}
  const mk = key => valOverall[key] || (valOverall[key] = { n: 0, hits: 0, brier: 0, ll: 0 });
  const lmk = (slug, key) => { const v = valByLeague[slug] || (valByLeague[slug] = {}); return v[key] || (v[key] = { n: 0, hits: 0, brier: 0, ll: 0 }); };
  const bin = (key, p, y) => { const s = mk(key); if (!s.cal) s.cal = {}; const b = Math.min(9, Math.max(0, Math.floor(p * 10))); const c = s.cal[b] || (s.cal[b] = { n: 0, sump: 0, sumy: 0 }); c.n++; c.sump += p; c.sumy += y; };
  function grade(slug, P, hs, as, d) {
    if (P) for (const r of [["1X2","Home win",P.pH,hs>as],["1X2","Draw",P.pD,hs===as],["1X2","Away win",P.pA,hs<as],["DC1X","1X",P.pDC1X,hs>=as],["DC12","12",P.pDC12,hs!==as],["DCX2","X2",P.pDCX2,hs<=as]]) if (valRows.length < 40000) valRows.push({d:d,m:r[0],s:r[1],p:+r[2].toFixed(3),y:r[3]?1:0});
    const out = { "1X2": hs > as ? "H" : hs === as ? "D" : "A" };
    const bin1 = [["O1.5", P.pO15, hs + as > 1.5], ["O2.5", P.pO25, hs + as > 2.5], ["U2.5", P.pU25, hs + as < 2.5], ["U3.5", P.pU35, hs + as < 3.5], ["BTTS", P.pBttsY, hs > 0 && as > 0]];
    // 1X2 multiclass brier + logloss
    const s1 = mk("1X2"), l1 = lmk(slug, "1X2");
    for (const s of [s1, l1]) {
      s.n++;
      const y = { H: hs > as ? 1 : 0, D: hs === as ? 1 : 0, A: hs < as ? 1 : 0 };
      const b = Math.pow(P.pH - y.H, 2) + Math.pow(P.pD - y.D, 2) + Math.pow(P.pA - y.A, 2);
      s.brier += b; s.ll += -Math.log(Math.max(y.H ? P.pH : y.D ? P.pD : P.pA, 1e-12));
      if ((y.H && P.pH >= P.pA) || (y.A && P.pA > P.pH) || (y.D && P.pD > P.pH && P.pD >= P.pA)) s.hits++;
    }
    for (const [key, p, y] of bin1) {
      for (const s of [mk(key), lmk(slug, key)]) {
        s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12)));
        if ((p >= 0.5) === y) s.hits++;
      }
      bin(key, p, y ? 1 : 0);
    }
    // double chance graded as its own binary set
    for (const [key, p, y] of [["DC1X", P.pDC1X, hs >= as], ["DC12", P.pDC12, hs !== as], ["DCX2", P.pDCX2, hs <= as]]) {
      for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
    }
  }

  // chronological walk-forward backtest, then the same pass leaves final state for prediction
  for (const d of dates) {
    const todays = {};
    for (const m of td.days[d]) {
      const slug = m[0];
      const key = stateKey(slug, m[1], m[2]);
      if (!key) continue;
      const st = L[key];
      if (st.n >= 5 && !todays[slug]) todays[slug] = true;
      if (st.n >= 5) { const lp = lambdas(st, norm(m[1]), norm(m[2])); if (lp) grade(key, probs(matrix(lp.lh, lp.la)), m[3], m[4], d); }
    }
    for (const m of td.days[d]) { const key = stateKey(m[0], m[1], m[2]); if (key) addMatch(L[key], m[1], m[2], m[3], m[4]); }
  }
  for (const key in valOverall) { const s = valOverall[key]; s.acc = s.n ? +(s.hits / s.n).toFixed(3) : null; s.brier = s.n ? +(s.brier / s.n).toFixed(4) : null; s.ll = s.n ? +(s.ll / s.n).toFixed(4) : null; }
  const leagueCount = {};
  for (const slug in L) { if (!L[slug].n) continue; leagueCount[slug] = L[slug].n; const v = valByLeague[slug]; if (v) for (const k in v) { v[k].acc = v[k].n ? +(v[k].hits / v[k].n).toFixed(3) : null; v[k].brier = v[k].n ? +(v[k].brier / v[k].n).toFixed(4) : null; v[k].ll = v[k].n ? +(v[k].ll / v[k].n).toFixed(4) : null; } }

  let m0={}, slugMap={};
  for(const f of ["data/d-1.json","data/d0.json","data/d1.json"]){try{const f0=JSON.parse(fs.readFileSync(f,"utf8"));for(const it of (f0.response||[])){const fid=it.fixture&&it.fixture.id;const lgN=norm(((it.league||{}).name)||"");const meta={ln:((it.league||{}).name)||"",cn:((it.league||{}).country)||"",ko:(it.fixture&&it.fixture.date)||""};if(fid)m0[fid]=meta;if(lgN)slugMap[lgN]=meta;}}catch(e){}}
  // bookmaker odds where a priced copy of the fixture exists at build time
  const dailyOdds = {};
  const SEL2ODD = { homewin: "homewin", draw: "draw", awaywin: "awaywin", over15: "over15goals", over25: "over25goals", under25: "under25goals", under35: "under35goals", bttsyes: "bothteamstoscore", bttsno: "bothteamsnotoscore" };
  try { const dj = JSON.parse(fs.readFileSync("data/daily.json", "utf8"));
    const addMk = (id, arr) => { if (!arr) return; const o = {}; for (const x of arr) { if (!x || x.kind !== "single" || !x.odd) continue; o[norm(x.market)] = +x.odd; } if (Object.keys(o).length) dailyOdds[id] = o; };
    for (const r2 of (dj.m || [])) addMk(r2.id, r2.markets);
    for (const e of (dj.px || [])) addMk(e.id, e.markets);
  } catch (e) {}
  // today's predictions
  const picks = {}, rejected = { league_too_small: 0, thin_team_history: 0, league_baseline_outlier: 0, identity_excluded: 0 };
  let withPick = 0, matched = 0;
  for (const fid in all.m) {
    const r = all.m[fid], nm = r.nm || [];
    if (nm.length !== 2) continue;
    const lg = norm(r.lg || "");
    const stKey = stateKey(lg, nm[0], nm[1]);
    const st = stKey ? L[stKey] : null;
    const kd = r.kd || "";
    const meta = m0[fid] || slugMap[lg] || {};
    if (kd && kd < all.date) continue;
    if (keptTeam[lg] && !stKey) { rejected.identity_excluded++; continue; }
    if (!st || st.n < 5) { rejected.league_too_small++; continue; }
    const lp = lambdas(st, norm(nm[0]), norm(nm[1]));
    if (!lp) { rejected.thin_team_history++; continue; }
    if (!(lp.avgGoals >= 1.2 && lp.avgGoals <= 6.5 && lp.avgHome >= 0.2 && lp.avgAway >= 0.2)) { rejected.league_baseline_outlier++; continue; }
    matched++;
    const P = probs(matrix(lp.lh, lp.la));
    const probs4 = {};
    for (const k in P) probs4[k] = +P[k].toFixed(4);
    const cands = [
      { m: "1X2", sel: "Home win", p: P.pH, t: "1X2" }, { m: "1X2", sel: "Draw", p: P.pD, t: "1X2" }, { m: "1X2", sel: "Away win", p: P.pA, t: "1X2" },
      { m: "DC", sel: "Home or draw", p: P.pDC1X, t: "DC1X" }, { m: "DC", sel: "Home or away", p: P.pDC12, t: "DC12" }, { m: "DC", sel: "Draw or away", p: P.pDCX2, t: "DCX2" }, // stage: DC publishes now (validated 0.70 threshold, calibration-weighted like goal lines)
      { m: "O/U", sel: "Over 1.5", p: P.pO15, t: "O1.5" }, { m: "O/U", sel: "Over 2.5", p: P.pO25, t: "O2.5" },
      { m: "O/U", sel: "Under 2.5", p: P.pU25, t: "U2.5" }, { m: "O/U", sel: "Under 3.5", p: P.pU35, t: "U3.5" },
      // BTTS withheld from publication for now (dry run: High tier 6 picks at 50%); it stays fully validated and graded
    ];
    let rejectedM = null;
    const minTeamN = Math.min(lp.thN, lp.taN);
    if (st.n < 8) rejectedM = { reason: "league_too_small", detail: st.n + " matches on file for this league (need 8+)" };
    else if (minTeamN < 3) rejectedM = { reason: "thin_team_history", detail: "a team has only " + minTeamN + " match(es) on file in this league (need 3+)" };
    let best = null;
    if (!rejectedM) {
      const tierFor = c => { const lv = (valByLeague[stKey] || {})[c.t]; return lv && lv.n >= 10 && lv.acc != null ? lv.acc : ((valOverall[c.t] && valOverall[c.t].acc) || null); };
      const vNFor = c => { const lv = (valByLeague[stKey] || {})[c.t]; return lv && lv.n >= 10 ? lv.n : ((valOverall[c.t] || {}).n || 0); };
      const res = isReserve(norm(nm[0])) || isReserve(norm(nm[1]));
      const newLeague = lp.thN < 5 || lp.taN < 5;
      // calibration weighting: pull a probability toward the market's own
      // validated hit rate, weighted by backtest sample size; never inflate
      const ok = cands.map(c => { const tier = tierFor(c), vN = vNFor(c);
        const pAdj = (tier != null && tier < c.p && vN > 0) ? c.p + (tier - c.p) * (vN / (vN + 8)) : c.p;
        return Object.assign({}, c, { p_adj: pAdj, tier, vN }); })
        .filter(c => c.p_adj >= THRESH[c.t]).sort((x, y) => y.p_adj - x.p_adj);
      if (ok.length) {
        const c = ok[0];
        const tier = c.tier, vN = c.vN;
        let label = "Low";
        const thin = minTeamN < 3 || vN < 8;
        if (!thin && !newLeague && !res && !stale && c.p_adj >= 0.65 && tier >= 0.62) label = "High";
        else if (c.p_adj >= 0.58 && tier >= 0.50) label = "Medium";
        best = { market: c.m, sel: c.sel, p: +c.p.toFixed(4), p_adj: +c.p_adj.toFixed(4), confidence: { label, tier: tier == null ? null : +tier.toFixed(3), validated_n: vN } };
        const od = dailyOdds[fid], oddKey = SEL2ODD[norm(c.sel)];
        if (od && oddKey && od[oddKey] > 1) { best.odd = od[oddKey]; best.ev = +((c.p_adj * od[oddKey]) - 1).toFixed(3); }
        withPick++;
      }
    }
    picks[fid] = { id: fid, nm, lg: r.lg, kd, ln: meta.ln || "", cn: meta.cn || "", ko: meta.ko || kd, model: { lh: +lp.lh.toFixed(3), la: +lp.la.toFixed(3) }, baseline: { avg_goals: +lp.avgGoals.toFixed(2), avg_home: +lp.avgHome.toFixed(2), avg_away: +lp.avgAway.toFixed(2), n: st.n }, team_flags: { new_league_h: lp.thN < 5, new_league_a: lp.taN < 5 },
      probs: probs4, best, rejected: rejectedM,
      reserve: { h: isReserve(norm(nm[0])), a: isReserve(norm(nm[1])) },
      sample: { lg_matches: st.n, home_n: lp.thN, away_n: lp.taN } };
  }
  const valOut = { generated: new Date().toISOString(), store_days: storeDays, store_last: storeLast,
    method: "chronological walk-forward: each match graded with ratings fitted only on earlier matches of its league; leagues need 5+ prior matches",
    overall: valOverall, calibration: Object.fromEntries(Object.entries(valOverall).map(([k, v]) => [k, v.cal || {}])), per_league_n: leagueCount, identity: { slugs_split: Object.keys(keptTeam).sort(), branches: branchCount, matches_excluded: identityExcluded },
    leagues_with_validation: Object.keys(valByLeague).length };
  fs.writeFileSync("data/universal-preds.json", JSON.stringify({ generated: new Date().toISOString(), date: all.date,
    model: "universal-dixon-coles-v1 (rho=-0.05, shrinkage K=3, K=6 under 3 matches, K=8 reserve teams, per-league fit; shared league names are split per country branch; picks publish only when both teams have 3+ matches on file in the league)",
    markets: ["1X2", "DC 1X/12/X2", "Over/Under 1.5/2.5/3.5", "BTTS Yes/No"],
    freshness: { store_days: storeDays, store_last: storeLast, stale_days: staleDays, generated: new Date().toISOString() },
    validation_summary: { n: valOverall["O2.5"].n, markets: Object.fromEntries(Object.entries(valOverall).map(([k, v]) => [k, { n: v.n, acc: v.acc, brier: v.brier, ll: v.ll }])), bands: Object.fromEntries(Object.entries(valOverall).map(([k, v]) => [k, Object.fromEntries(Object.entries(v.cal || {}).map(([b, c]) => [b, { n: c.n, rate: c.n ? +(c.sumy / c.n).toFixed(3) : null, avg_p: c.n ? +(c.sump / c.n).toFixed(3) : null }]))])) },
    counts: { fixtures_matched: matched, with_pick: withPick, rejected: rejected }, picks }, null, 1));
  for (const key in valOverall) delete valOverall[key].cal;
  valOut.picks = valRows;
  fs.writeFileSync("data/universal-validation.json", JSON.stringify(valOut, null, 1));
  let audit = []; try { audit = JSON.parse(fs.readFileSync("data/universal-audit.json", "utf8")); } catch (e) {}
  audit.push({ at: new Date().toISOString(), run: "universal", matched, with_pick: withPick, rejected, store_days: storeDays, store_last: storeLast });
  fs.writeFileSync("data/universal-audit.json", JSON.stringify(audit.slice(-60), null, 1));
  const o = valOverall;
  console.log(`universal: store ${storeDays}d/${storeLast}, matched ${matched}, with_pick ${withPick}, rejected ${JSON.stringify(rejected)}`);
  console.log(`validation: 1X2 acc ${o["1X2"].acc} brier ${o["1X2"].brier} ll ${o["1X2"].ll} | O2.5 ${o["O2.5"].acc}/${o["O2.5"].brier}/${o["O2.5"].ll} | BTTS ${o["BTTS"].acc}/${o["BTTS"].brier}/${o["BTTS"].ll} | DC1X ${o["DC1X"].acc}/${o["DC1X"].brier}/${o["DC1X"].ll}`);
})();
