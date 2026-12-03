// LLIE Stage 3+4: league-adjusted Dixon-Coles prediction model + market selector
// with validated confidence labels. Pure local math, zero API calls.
// Reads data/llie-history.json (stage 2), data/llie-stats.json, all.json (today's
// fixtures), data/llie-validation.json (stage 5 walk-forward). Writes
// data/llie-preds.json and appends to data/llie-audit.json.
const fs = require("fs");
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const RHO = -0.05, K = 3, MAXG = 10;

function pois(l, k) { let p = Math.exp(-l) * Math.pow(l, k); for (let i = 2; i <= k; i++) p /= i; return p; }

function scoreMatrix(lh, la) {
  const m = [];
  let tot = 0;
  for (let x = 0; x <= MAXG; x++) { m.push([]); for (let y = 0; y <= MAXG; y++) {
    let p = pois(lh, x) * pois(la, y);
    if (x === 0 && y === 0) p *= 1 - lh * la * RHO;
    else if (x === 0 && y === 1) p *= 1 + lh * RHO;
    else if (x === 1 && y === 0) p *= 1 + la * RHO;
    else if (x === 1 && y === 1) p *= 1 - RHO;
    p = Math.max(p, 1e-12); m[x].push(p); tot += p;
  } }
  for (let x = 0; x <= MAXG; x++) for (let y = 0; y <= MAXG; y++) m[x][y] /= tot;
  return m;
}

function probsFromMatrix(m) {
  let h = 0, d = 0, a = 0, o25 = 0, btts = 0;
  for (let x = 0; x <= MAXG; x++) for (let y = 0; y <= MAXG; y++) {
    const p = m[x][y];
    if (x > y) h += p; else if (x === y) d += p; else a += p;
    if (x + y > 2.5) o25 += p;
    if (x > 0 && y > 0) btts += p;
  }
  return { pH: h, pD: d, pA: a, pO25: o25, pU25: 1 - o25, pBttsY: btts, pBttsN: 1 - btts };
}

// fit team attack/defence for one competition from its history matches
function fit(matches) {
  const avgGoals = matches.reduce((s, m) => s + m[2] + m[3], 0) / matches.length;
  const avgHome = matches.reduce((s, m) => s + m[2], 0) / matches.length;
  const avgAway = matches.reduce((s, m) => s + m[3], 0) / matches.length;
  const base = avgGoals / 2;
  const T = {};
  for (const [h, a, hs, as] of matches) {
    for (const [name, gf, ga] of [[h, hs, as], [a, as, hs]]) {
      const t = T[norm(name)] || (T[norm(name)] = { name, n: 0, gf: 0, ga: 0 });
      t.n++; t.gf += gf; t.ga += ga;
    }
  }
  for (const k in T) {
    const t = T[k], w = t.n / (t.n + K);
    t.att = 1 + w * ((t.gf / t.n) / base - 1);
    t.def = 1 + w * ((t.ga / t.n) / base - 1);
  }
  return { avgGoals, avgHome, avgAway, base, teams: T };
}

(async () => {
  const reg = JSON.parse(fs.readFileSync("data/llie-competitions.json", "utf8"));
  const hist = JSON.parse(fs.readFileSync("data/llie-history.json", "utf8"));
  const all = JSON.parse(fs.readFileSync(fs.existsSync("all.json") ? "all.json" : "data/all.json", "utf8"));
  let val = null;
  try { val = JSON.parse(fs.readFileSync("data/llie-validation.json", "utf8")); } catch (e) {}

  const comps = reg.competitions.map(c => ({ id: c.id, slugs: new Set((c.kickoff_slugs || []).map(norm)), seeds: new Set((c.seed_clubs || []).map(norm)) }));
  const histBy = {};
  for (const date of Object.keys(hist.days)) for (const cid in hist.days[date]) {
    (histBy[cid] = histBy[cid] || []).push(...hist.days[date][cid]);
  }

  const today = all.date || new Date().toISOString().slice(0, 10);
  const picks = [], excludedCup = [];
  for (const fid in all.m) {
    const r = all.m[fid], nm = r.nm || [];
    if (nm.length !== 2) continue;
    const kd = r.kd || "";
    if (kd && kd < today) continue;
    const h = norm(nm[0]), a = norm(nm[1]);
    const hit = comps.find(c => c.seeds.has(h) && c.seeds.has(a));
    if (!hit) continue;
    if (!hit.slugs.has(norm(r.lg || ""))) { excludedCup.push({ id: fid, nm, comp: hit.id, lg: r.lg }); continue; }
    const matches = histBy[hit.id] || [];
    if (matches.length < 5) continue; // not enough league history yet
    const f = fit(matches);
    const th = f.teams[h], ta = f.teams[a];
    if (!th || !ta) continue;
    const lh = Math.min(4.5, Math.max(0.2, f.avgHome * th.att * ta.def));
    const la = Math.min(4.5, Math.max(0.2, f.avgAway * ta.att * th.def));
    const P = probsFromMatrix(scoreMatrix(lh, la));
    const cands = [
      { market: "1X2", sel: "Home win", p: P.pH }, { market: "1X2", sel: "Away win", p: P.pA },
      { market: "O/U 2.5", sel: "Over 2.5", p: P.pO25 }, { market: "O/U 2.5", sel: "Under 2.5", p: P.pU25 },
      { market: "BTTS", sel: "BTTS Yes", p: P.pBttsY }, { market: "BTTS", sel: "BTTS No", p: P.pBttsN }
    ];
    const thresholds = { "1X2": 0.55, "O/U 2.5": 0.60, "BTTS": 0.60 };
    const ok = cands.filter(c => c.p >= thresholds[c.market]).sort((x, y) => y.p - x.p);
    // confidence: validated walk-forward accuracy for this market/competition, capped by sample size
    const mktName = ok.length ? ok[0].market : "1X2";
    const vc = val && val.per_comp && val.per_comp[hit.id];
    const vAll = val && val.overall;
    const tier = (vc && vc.markets && vc.markets[mktName] && vc.markets[mktName].acc) || (vAll && vAll.markets && vAll.markets[mktName] && vAll.markets[mktName].acc) || null;
    const vN = (vc && vc.markets && vc.markets[mktName] && vc.markets[mktName].n) || 0;
    let label = "Low", conf = null;
    if (ok.length) {
      const p = ok[0].p;
      const sampleThin = Math.min(th.n, ta.n) < 3 || vN < 8;
      if (!sampleThin && p >= 0.65 && tier >= 0.62) label = "High";
      else if (p >= 0.58 && tier >= 0.50) label = "Medium";
      conf = { label, tier: tier == null ? null : +tier.toFixed(3), validated_n: vN };
    }
    picks.push({
      id: fid, nm, lg: r.lg, comp: hit.id, kd, st: r.st || null,
      model: { lh: +lh.toFixed(3), la: +la.toFixed(3) },
      probs: { pH: +P.pH.toFixed(4), pD: +P.pD.toFixed(4), pA: +P.pA.toFixed(4), pO25: +P.pO25.toFixed(4), pU25: +P.pU25.toFixed(4), pBttsY: +P.pBttsY.toFixed(4), pBttsN: +P.pBttsN.toFixed(4) },
      pick: ok.length ? { market: ok[0].market, sel: ok[0].sel, p: +ok[0].p.toFixed(4), confidence: conf } : null,
      sample: { comp_matches: matches.length, home_matches: th.n, away_matches: ta.n }
    });
  }
  picks.sort((x, y) => (y.pick ? y.pick.p : 0) - (x.pick ? x.pick.p : 0));
  const out = {
    generated: new Date().toISOString(), date: today, model: "llie-dixon-coles-v1 (rho=-0.05, shrinkage K=3, per-competition fit)",
    confidence_scale: { High: "pick probability >=0.65 and this market's walk-forward accuracy >=62% with enough sample", Medium: ">=0.58 and >=50%", Low: "below that, or either team has under 3 matches on file" },
    validation_summary: val ? val.overall : null,
    counts: { fixtures_matched: picks.length, cup_excluded: excludedCup.length, with_pick: picks.filter(p => p.pick).length },
    picks, cup_excluded: excludedCup
  };
  fs.writeFileSync("data/llie-preds.json", JSON.stringify(out, null, 1));

  // audit trail (stage 11): append one entry per run, keep the last 60
  let audit = [];
  try { audit = JSON.parse(fs.readFileSync("data/llie-audit.json", "utf8")); } catch (e) {}
  audit.push({ at: new Date().toISOString(), run: "predict", date: today, matched: picks.length, with_pick: out.counts.with_pick, cup_excluded: excludedCup.length, history_matches: Object.values(histBy).reduce((s, a) => s + a.length, 0), validation: val ? val.generated : null });
  fs.writeFileSync("data/llie-audit.json", JSON.stringify(audit.slice(-60), null, 1));
  console.log(`LLIE predict: ${picks.length} matched, ${out.counts.with_pick} with a confident pick, ${excludedCup.length} cup ties excluded`);
})();
