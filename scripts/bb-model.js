// Fixturio basketball prediction model. Pure local computation from the
// stored results database: zero API requests for any market. Two passes:
//   1) walk-forward calibration over every stored finished game - each game
//      is graded with pre-game state only (no leakage), which both validates
//      the model and measures per-league spreads (sigma) for totals, team
//      totals, margins and first-half totals;
//   2) prediction for today's priced games.
// Markets are produced only where stored data supports them. Player stats
// and injuries have no data source on the free plan and are never fabricated;
// quarter winner/team-total/handicap markets wait until the quarter-score
// store is deep enough (a few hundred games today, growing daily).
// Core: margin model (last completed season shrunk heavily + this season
// lightly, per league, real home advantage) ensembled with ELO ratings that
// also weigh winning margins, then blended with the market's implied
// probability (market weighs more when data is thin, blend clamped) so a
// thin-data league can never print a wild number.
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
function Phi(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  let p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  if (x > 0) p = 1 - p;
  return Math.min(0.999, Math.max(0.001, p));
}
const r4 = (x) => (x == null ? null : +x.toFixed(4));
const clampSd = (x, isTotal) => (Number.isFinite(x) ? Math.min(isTotal ? 30 : 18, Math.max(isTotal ? 14 : 6, x)) : null);
const DEF_SD_M = 11.5, DEF_SD_T = 20, DEF_SD_TP = 12, DEF_SD_H = 12;
const K_CUR = 4, K_PRIOR = 12, K_LEAGUE = 10, FORM_GAMES = 5;
const QUAL_TEAM = 3, QUAL_LEAGUE = 10, BLEND_CAP = 0.12;
const ELO_K = 20, ELO_BASE = 1500;
const ENSEMBLE_W_MARGIN = 0.5;
const HALF_MIN_LEAGUE_QS = 30, HALF_MIN_TEAM_QS = 3;

function newPool() { return { n: 0, hw: 0, ms: 0, m2: 0, ts: 0, t2: 0, T: {} }; }
function addGame(pool, h, a, hs, as) {
  pool.n++;
  if (hs > as) pool.hw++;
  pool.ms += hs - as; pool.m2 += (hs - as) * (hs - as);
  pool.ts += hs + as; pool.t2 += (hs + as) * (hs + as);
  const up = (name, own, pf, pa) => {
    const t = pool.T[name] || (pool.T[name] = { n: 0, w: 0, m: 0, pf: 0, pa: 0, form: [] });
    t.n++; t.m += own; t.pf += pf; t.pa += pa; if (own > 0) t.w++;
    t.form.push(own); if (t.form.length > FORM_GAMES) t.form.shift();
  };
  up(norm(h), hs - as, hs, as);
  up(norm(a), as - hs, as, hs);
}
function teamView(pool, name) {
  const t = pool.T[name];
  if (!t || !t.n) return null;
  return { n: t.n, w: t.w, m: t.m / t.n, pf: t.pf / t.n, pa: t.pa / t.n, form: t.form.slice(), fw: t.form.filter((x) => x > 0).length, fl: t.form.filter((x) => x <= 0).length };
}
function teamMargin(cur, prior) {
  let curM = null, priM = null;
  if (cur && cur.n) curM = cur.m * (cur.n / (cur.n + K_CUR));
  if (prior && prior.n) priM = prior.m * (prior.n / (prior.n + K_PRIOR));
  if (curM != null && priM != null) { const wC = cur.n / (cur.n + 6); return wC * curM + (1 - wC) * priM; }
  return curM != null ? curM : priM;
}
function leagueHomeAdv(cur, prior) {
  const one = (p) => (p && p.n ? ((p.hw - (p.n - p.hw)) / p.n) * (p.n / (p.n + K_LEAGUE)) : null);
  const c = one(cur), pr = one(prior);
  if (c != null && pr != null) { const wC = cur.n / (cur.n + 10); return wC * c + (1 - wC) * pr; }
  return c != null ? c : pr;
}
const shrink = (v, n, lgAvg, k) => (lgAvg == null || v == null || !n ? null : lgAvg + (v - lgAvg) * (n / (n + k)));
const sdOfRes = (arr, isTotal) => {
  if (!arr || arr.length < 20) return null;
  const n = arr.length, mu = arr.reduce((s, x) => s + x, 0) / n;
  return clampSd(Math.sqrt(arr.reduce((s, x) => s + (x - mu) * (x - mu), 0) / n), isTotal);
};
const sdOf = (v, isTotal) => {
  const n = v.n, s = isTotal ? v.ts : v.ms, s2 = isTotal ? v.t2 : v.m2;
  if (!n) return null;
  return clampSd(Math.sqrt(Math.max(0, s2 / n - (s / n) * (s / n))), isTotal);
};

// run(results, picks, quarters): produce the full engine output.
function run(results, picks, quarters) {
  const games = results && Array.isArray(results.games) ? results.games.filter((g) => g && g.d && g.h && g.a && g.hs != null && g.as != null) : [];
  const rows = picks && Array.isArray(picks.m) ? picks.m : [];
  const xmRows = picks && Array.isArray(picks.xm) ? picks.xm : [];
  const xRows = picks && Array.isArray(picks.x) ? picks.x : [];
  const curN = games.filter((g) => g.s !== "prior").length, priN = games.length - curN;

  const L = {};
  const lgOf = (lg) => (L[lg] || (L[lg] = { prior: newPool(), cur: newPool(), elo: {}, eloN: {}, qShare: { n: 0, s: 0 }, qTeams: {} }));
  const WF = {};
  const wfOf = (lg) => (WF[lg] || (WF[lg] = newPool()));
  const mRes = {}, tRes = {}, tpRes = {}, hRes = {};
  const eloGet = (lg, team) => (lg.elo[team] != null ? lg.elo[team] : ELO_BASE);
  const eloUpd = (lg, h, a, hs, as, adv) => {
    const eh = eloGet(lg, h), ea = eloGet(lg, a);
    const diff = eh - ea + adv;
    const e = 1 / (1 + Math.pow(10, -diff / 400));
    const mov = Math.abs(hs - as);
    const mult = Math.log(mov + 1) * (2.2 / (diff * 0.001 + 2.2));
    const ch = ELO_K * mult * ((hs > as ? 1 : 0) - e);
    lg.elo[h] = eh + ch; lg.elo[a] = ea - ch;
    lg.eloN[h] = (lg.eloN[h] || 0) + 1; lg.eloN[a] = (lg.eloN[a] || 0) + 1;
  };

  const val = { n: 0, hits: 0, hitsElo: 0, hitsEns: 0, brier: 0, brierElo: 0, brierEns: 0, ll: 0, llEns: 0, from: null, to: null };
  const tot = { n: 0, ae: 0 };
  const tp = { n: 0, ae: 0 };
  const mrg = { n: 0, ae: 0 };
  const half = { n: 0, ae: 0 };

  // ---- pass 1: walk-forward calibration over every stored game ----
  for (const g of games.slice().sort((x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : x.gid - y.gid))) {
    const key = norm(g.lg), lg = lgOf(key), h = norm(g.h), a = norm(g.a);
    const hs = g.hs, as = g.as, y = hs > as ? 1 : 0;
    const wf = wfOf(key);
    const th = teamView(wf, h), ta = teamView(wf, a);
    const lgAvg = wf.n >= 5 ? wf.ts / wf.n : null;
    const hadv = ((wf.hw - (wf.n - wf.hw)) / wf.n) * (wf.n / (wf.n + K_LEAGUE)) || 0;
    if (th && ta && th.n >= 2 && ta.n >= 2 && wf.n >= 8 && lgAvg != null) {
      const em = teamMargin(th, null) - teamMargin(ta, null) + hadv;
      const pM = Phi(em / DEF_SD_M);
      const pElo = 1 / (1 + Math.pow(10, -(eloGet(lg, h) - eloGet(lg, a) + hadv) / 400));
      const pEns = ENSEMBLE_W_MARGIN * pM + (1 - ENSEMBLE_W_MARGIN) * pElo;
      val.n++; val.hits += (pM >= 0.5 ? 1 : 0) === y ? 1 : 0; val.hitsElo += (pElo >= 0.5 ? 1 : 0) === y ? 1 : 0; val.hitsEns += (pEns >= 0.5 ? 1 : 0) === y ? 1 : 0;
      val.brier += Math.pow(pM - y, 2); val.brierElo += Math.pow(pElo - y, 2); val.brierEns += Math.pow(pEns - y, 2);
      val.ll += -(y ? Math.log(pM) : Math.log(1 - pM)); val.llEns += -(y ? Math.log(pEns) : Math.log(1 - pEns));
      if (val.from == null) val.from = g.d;
      val.to = g.d;
      const tAvg = lgAvg / 2; // league mean points per TEAM per game
      const eH = (shrink(th.pf, th.n, tAvg, 8) + shrink(ta.pa, ta.n, tAvg, 8)) / 2;
      const eA = (shrink(ta.pf, ta.n, tAvg, 8) + shrink(th.pa, th.n, tAvg, 8)) / 2;
      if (eH != null && eA != null) {
        const eTot = eH + eA;
        (tRes[key] = tRes[key] || []).push(eTot - (hs + as)); tot.n++; tot.ae += Math.abs(eTot - (hs + as));
        (tpRes[key] = tpRes[key] || []).push(eH - hs, eA - as); tp.n++; tp.ae += Math.abs(eH - hs) + Math.abs(eA - as);
        (mRes[key] = mRes[key] || []).push(em - (hs - as)); mrg.n++; mrg.ae += Math.abs(em - (hs - as));
      }
    }
    const qs = g.qs;
    if (qs && qs.h && qs.a && qs.h[0] != null && qs.h[1] != null && qs.a[0] != null && qs.a[1] != null) {
      const ft = hs + as, hf = qs.h[0] + qs.h[1] + qs.a[0] + qs.a[1];
      if (ft > 0) {
        const share = hf / ft;
        if (lg.qShare.n >= HALF_MIN_LEAGUE_QS) {
          const sh = lg.qShare.s / lg.qShare.n;
          (hRes[key] = hRes[key] || []).push(hf - sh * ft);
          half.n++; half.ae += Math.abs(hf - sh * ft);
        }
        lg.qShare.n++; lg.qShare.s += share;
      }
      const qUp = (name, pf, pa) => { const q = lg.qTeams[name] || (lg.qTeams[name] = { n: 0, pf: 0, pa: 0 }); q.n++; q.pf += pf; q.pa += pa; };
      qUp(h, qs.h[0] + qs.h[1], qs.a[0] + qs.a[1]);
      qUp(a, qs.a[0] + qs.a[1], qs.h[0] + qs.h[1]);
    }
    // the walk-forward pool (validation views) AND the production pools
    // (prior/cur shrinkage for today's predictions) both get the game
    if (g.s === "prior") addGame(lg.prior, g.h, g.a, hs, as); else addGame(lg.cur, g.h, g.a, hs, as);
    addGame(wf, g.h, g.a, hs, as);
    eloUpd(lg, h, a, hs, as, hadv);
  }

  const out = {
    generated: new Date().toISOString(),
    date: (picks && picks.date) || null,
    method: "Ensemble engine, zero API requests: (a) margin model - last completed season's results heavily shrunk, this season's lightly, per league with real home advantage; (b) ELO ratings that also weigh winning margins; combined, then blended with the market's implied probability (the market weighs more when data is thin and the blend never swings more than " + BLEND_CAP + " from it). Totals, team totals and handicaps come from an expected-points model with per-league spreads measured on the stored results; first-half totals from the stored quarter scores. Qualified only when both teams have " + QUAL_TEAM + "+ stored games in that league and the league has " + QUAL_LEAGUE + "+. Player statistics and injuries have no data source on the free plan and are never fabricated; quarter winner markets wait until the quarter-score store is deep enough.",
    window: { prior_games: priN, cur_games: curN },
    validation: null, games: {}, qualified: 0, safest: [],
    rejected: { thin_team_history: 0, league_too_small: 0 },
    unsupported: { player_stats: "no data source on the free plan", injuries: "no data source on the free plan", quarter_winner: "quarter-score store still small; graded as data accumulates" }
  };

  const SIG_M = {}, SIG_T = {}, SIG_TP = {}, SIG_H = {};
  for (const k in mRes) SIG_M[k] = sdOfRes(mRes[k], false) || DEF_SD_M;
  for (const k in tRes) SIG_T[k] = sdOfRes(tRes[k], true) || DEF_SD_T;
  for (const k in tpRes) SIG_TP[k] = sdOfRes(tpRes[k], false) || DEF_SD_TP;
  for (const k in hRes) SIG_H[k] = sdOfRes(hRes[k], true) || DEF_SD_H;
  const sig = (map, key, def) => (map[key] != null ? map[key] : def);

  out.validation = val.n ? {
    n: val.n, acc_margin: +(val.hits / val.n).toFixed(3), acc_elo: +(val.hitsElo / val.n).toFixed(3), acc: +(val.hitsEns / val.n).toFixed(3),
    brier_margin: +(val.brier / val.n).toFixed(4), brier_elo: +(val.brierElo / val.n).toFixed(4), brier: +(val.brierEns / val.n).toFixed(4),
    ll: +(val.llEns / val.n).toFixed(4), from: val.from, to: val.to,
    totals: tot.n ? { n: tot.n, mae: +(tot.ae / tot.n).toFixed(2) } : null,
    team_points: tp.n ? { n: tp.n, mae: +(tp.ae / (2 * tp.n)).toFixed(2) } : null,
    margin: mrg.n ? { n: mrg.n, mae: +(mrg.ae / mrg.n).toFixed(2) } : null,
    half: half.n ? { n: half.n, mae: +(half.ae / half.n).toFixed(2) } : null,
    note: "walk-forward on every stored finished game (" + val.from + " to " + val.to + "): each game graded with pre-game state only, no leakage. acc = shipped ensemble; acc_margin = margin model alone; acc_elo = ELO alone. Totals/team-points/margin/half errors are mean absolute errors on the same walk-forward, sample sizes shown."
  } : null;

  // ---- pass 2: predict today's priced games ----
  // group the bookmaker rows by game
  const byG = {};
  for (const r of rows) { (byG[r.game_id] = byG[r.game_id] || { ml: [], tot: [] }); if (/^home/i.test(r.market || "")) byG[r.game_id].ml.push(r); else if (/^away/i.test(r.market || "")) byG[r.game_id].ml.push(r); else if (/over|under/i.test(r.market || "")) byG[r.game_id].tot.push(r); }
  const xmByG = {};
  for (const r of xmRows) (xmByG[r.game_id] = xmByG[r.game_id] || []).push(r);
  const xByG = {};
  for (const r of xRows) xByG[r.game_id] = r;
  const qByG = {};
  if (quarters && quarters.games) for (const gid in quarters.games) qByG[gid] = quarters.games[gid];

  const ctx = {};
  const mkExp = (r) => {
    const gid = r.game_id;
    if (!gid) return null;
    let c = ctx[gid];
    if (c) return c;
    const lg = lgOf(norm(r.league)), h = norm(r.h), a = norm(r.a);
    const th = teamView(lg.cur, h), ta = teamView(lg.cur, a);
    const ph = teamView(lg.prior, h), pa = teamView(lg.prior, a);
    const nH = (th ? th.n : 0) + (ph ? ph.n : 0), nA = (ta ? ta.n : 0) + (pa ? pa.n : 0);
    const lgAvg = lg.cur.n >= 5 ? lg.cur.ts / lg.cur.n : (lg.prior.n >= 5 ? lg.prior.ts / lg.prior.n : null);
    c = ctx[gid] = {
      gid, lg, key: norm(r.league), h, a, th, ta, ph, pa, lgAvg, lgAvgRaw: lgAvg,
      nMin: Math.min(nH, nA), curMin: Math.min(th ? th.n : 0, ta ? ta.n : 0),
      entry: {
        teams: { h: r.h, a: r.a, league: r.league },
        sample: {
          league_prior_n: lg.prior.n, league_cur_n: lg.cur.n,
          home_prior_n: ph ? ph.n : 0, home_cur_n: th ? th.n : 0,
          away_prior_n: pa ? pa.n : 0, away_cur_n: ta ? ta.n : 0,
          home_form: th && th.form.length >= 3 ? th.fw + "-" + th.fl : null,
          away_form: ta && ta.form.length >= 3 ? ta.fw + "-" + ta.fl : null
        },
        qualified: false, markets: []
      }
    };
    if (!nH || !nA) c.rej = "thin_team_history";
    else if (lg.prior.n + lg.cur.n < QUAL_LEAGUE) c.rej = "league_too_small";
    else if (c.nMin < QUAL_TEAM) c.rej = "thin_team_history";
    out.games[gid] = c.entry;
    if (c.rej) { out.rejected[c.rej] = (out.rejected[c.rej] || 0) + 1; return c; }
    // pre-compute the game's model quantities
    const hadv = leagueHomeAdv(lg.cur, lg.prior) || 0;
    c.em = teamMargin(th, ph) - teamMargin(ta, pa) + hadv;
    c.sdM = sig(SIG_M, c.key, DEF_SD_M);
    c.sdT = sig(SIG_T, c.key, DEF_SD_T);
    c.sdTP = sig(SIG_TP, c.key, DEF_SD_TP);
    c.sdH = sig(SIG_H, c.key, DEF_SD_H);
    c.pElo = 1 / (1 + Math.pow(10, -(eloGet(lg, h) - eloGet(lg, a) + hadv) / 400));
    c.pM = Phi(c.em / c.sdM);
    c.pEns = ENSEMBLE_W_MARGIN * c.pM + (1 - ENSEMBLE_W_MARGIN) * c.pElo;
    const tAvg2 = lgAvg != null ? lgAvg / 2 : null;
    c.eH = tAvg2 != null && th && ta ? (shrink(th.pf, th.n, tAvg2, 8) + shrink(ta.pa, ta.n, tAvg2, 8)) / 2 : null;
    c.eA = tAvg2 != null && th && ta ? (shrink(ta.pf, ta.n, tAvg2, 8) + shrink(th.pa, th.n, tAvg2, 8)) / 2 : null;
    c.eTot = c.eH != null ? c.eH + c.eA : null;
    const qs = lg.qShare.n >= HALF_MIN_LEAGUE_QS && lg.qTeams[h] && lg.qTeams[h].n >= HALF_MIN_TEAM_QS && lg.qTeams[a] && lg.qTeams[a].n >= HALF_MIN_TEAM_QS;
    c.halfOK = !!qs;
    c.halfShare = qs ? lg.qShare.s / lg.qShare.n : null;
    c.eHalf = c.halfOK && c.eTot != null ? c.halfShare * c.eTot : null;
    c.entry.projected = c.eH != null ? { h: Math.round(c.eH), a: Math.round(c.eA), total: Math.round(c.eTot) } : null;
    c.entry.qualified = true;
    out.qualified++;
    // explanation from real stored values
    const f = (v) => v == null ? "?" : (Math.round(v * 10) / 10);
    c.entry.explain = "form " + (c.entry.sample.home_form || "?") + "/" + (c.entry.sample.away_form || "?") +
      " · scored/allowed " + (c.eH != null ? f(c.eH) + "-" + f(c.eA) : "?") + " projected" +
      " · home edge " + (hadv >= 0 ? "+" : "") + f(hadv) + " pts (league n=" + (lg.prior.n + lg.cur.n) + ")";
    c.entry.risk = { margin_sd: r4(c.sdM), total_sd: r4(c.sdT), team_games: c.nMin, league_games: lg.prior.n + lg.cur.n };
    return c;
  };
  const blend = (c, pEng, pOdd) => {
    if (pOdd == null || !isFinite(pOdd)) return { p: pEng, blended: false };
    const w = Math.min(0.4, c.nMin / (c.nMin + 8));
    let pb = w * pEng + (1 - w) * pOdd;
    pb = Math.min(pOdd + BLEND_CAP, Math.max(pOdd - BLEND_CAP, pb));
    return { p: pb, blended: true };
  };
  const confMk = (c, pb, allowHigh) => (allowHigh && c.curMin >= 8 && c.lg.cur.n >= 30 && pb >= 0.65 ? "high" : (c.curMin >= 8 && c.lg.cur.n >= 30 ? "medium" : "low"));
  const row = (c, market, line, side, pEng, pOdd, opts) => {
    const b = blend(c, pEng, pOdd);
    const r = {
      market, line: line != null ? line : null, selection: side,
      p_engine: r4(pEng), p_blend: r4(b.p), confidence: opts.conf || confMk(c, b.p, opts.allowHigh),
      engine_only: !b.blended
    };
    if (opts.projected != null) r.projected = opts.projected;
    if (opts.odd != null) r.odd = opts.odd;
    c.entry.markets.push(r);
    return r;
  };

  // moneyline + totals + the expanded markets, per game
  for (const gid in byG) {
    const g = byG[gid], c = mkExp(g.ml[0] || g.tot[0]);
    if (!c || c.rej) continue;
    // 1) moneyline (existing entry shape preserved)
    const mh = g.ml.find((r) => /^home/i.test(r.market)), ma = g.ml.find((r) => /^away/i.test(r.market));
    if (mh && ma) {
      const pOddH2 = (1 / mh.odd) / ((1 / mh.odd) + (1 / ma.odd));
      const rh = row(c, "Home team to win", null, "home", c.pEns, pOddH2, { odd: mh.odd });
      const ra = row(c, "Away team to win", null, "away", 1 - c.pEns, 1 - pOddH2, { odd: ma.odd });
      const best = rh.p_blend >= ra.p_blend ? rh : ra;
      const pOddBest = best.side === "home" ? pOddH2 : 1 - pOddH2;
      const conf = c.curMin >= 8 && c.lg.cur.n >= 30 && best.p_blend >= 0.65 && Math.abs(best.p_blend - pOddBest) <= 0.10 ? "high" : (c.curMin >= 4 && c.lg.cur.n >= 15 && best.p_blend >= 0.55 ? "medium" : "low");
      rh.confidence = conf; ra.confidence = conf;
      c.entry.moneyline = { side: best.side, p_engine: best.p_engine, p_blend: best.p_blend, confidence: conf, em: r4(c.em) };
    }
    // 2) match totals: the bookmaker's main lines (m rows) + alternative lines (xm)
    const totRows = g.tot.concat((xmByG[gid] || []).filter((r) => /^(over|under)/i.test(r.market)));
    const seenLine = {};
    for (const r of totRows) {
      const lm = parseFloat((String(r.market).match(/([\d.]+)\s*pts/i) || [])[1]);
      if (!isFinite(lm) || c.eTot == null) continue;
      const k2 = "T" + lm; if (seenLine[k2]) continue; seenLine[k2] = 1;
      const isOver = /^over/i.test(String(r.market).trim());
      const pEng = Phi((c.eTot - lm) / c.sdT);
      // pair with the opposite row's odd when available
      const opp = totRows.find((o) => o !== r && (isOver ? /^under/i.test(o.market) : /^over/i.test(o.market)) && parseFloat((String(o.market).match(/([\d.]+)\s*pts/i) || [])[1]) === lm);
      const pOdd = opp ? (isOver ? (1 / r.odd) / ((1 / r.odd) + (1 / opp.odd)) : (1 / r.odd) / ((1 / r.odd) + (1 / opp.odd))) : null;
      const sel = row(c, r.market, lm, isOver ? "over" : "under", isOver ? pEng : 1 - pEng, pOdd != null ? (isOver ? pOdd : 1 - pOdd) : null, { conf: confMk(c, blend(c, pEng, pOdd).p, false), projected: Math.round(c.eTot), odd: r.odd });
      sel.projected_total = Math.round(c.eTot * 10) / 10;
      if (!c.entry.totals) c.entry.totals = { line: lm, side: sel.selection, p_engine: sel.p_engine, p_blend: sel.p_blend, confidence: sel.confidence };
    }
    // 3) team totals from xm
    for (const r of (xmByG[gid] || []).filter((r) => /^home (over|under)/i.test(r.market) || /^away (over|under)/i.test(r.market))) {
      const lm = parseFloat((String(r.market).match(/([\d.]+)\s*pts/i) || [])[1]);
      if (!isFinite(lm)) continue;
      const isHome = /^home/i.test(r.market), isOver = /over/i.test(r.market);
      const exp = isHome ? c.eH : c.eA;
      if (exp == null) continue;
      const pEng = Phi((exp - lm) / c.sdTP);
      const base = isHome ? "Home" : "Away";
      const opp = (xmByG[gid] || []).find((o) => o !== r && new RegExp("^" + base + " " + (isOver ? "under" : "over") + " " + lm + " pts$", "i").test(o.market));
      const pOdd = opp ? (1 / r.odd) / ((1 / r.odd) + (1 / opp.odd)) : null;
      row(c, r.market, lm, (isHome ? "home" : "away") + "-" + (isOver ? "over" : "under"), isOver ? pEng : 1 - pEng, pOdd != null ? (isOver ? pOdd : 1 - pOdd) : null, { conf: confMk(c, blend(c, pEng, pOdd).p, false), projected: Math.round(exp * 10) / 10, odd: r.odd });
    }
    // 4) handicap from the stored extras (home-perspective line)
    const xrow = xByG[gid];
    if (xrow && xrow.hc && xrow.hc.line != null && isFinite(parseFloat(xrow.hc.line))) {
      const line = parseFloat(xrow.hc.line);
      const pEngH = Phi((c.em - line) / c.sdM);
      const pOddH = (1 / xrow.hc.oh) / ((1 / xrow.hc.oh) + (1 / xrow.hc.oa));
      row(c, "Handicap " + line + ": Home", line, "home", pEngH, pOddH, { conf: confMk(c, blend(c, pEngH, pOddH).p, false), odd: xrow.hc.oh });
      row(c, "Handicap " + line + ": Away", line, "away", 1 - pEngH, 1 - pOddH, { conf: confMk(c, blend(c, 1 - pEngH, 1 - pOddH).p, false), odd: xrow.hc.oa });
    }
    // 5) winning margin buckets (engine market, no bookmaker price)
    if (c.eTot != null) {
      const cmf = (x) => Phi((c.em - x) / c.sdM); // P(margin > x)
      const bks = [[1, 5], [6, 10], [11, 15], [16, 1000]];
      for (const [lo, hi] of bks) {
        const pH = hi === 1000 ? cmf(lo - 1) : cmf(lo - 1) - cmf(hi);
        if (pH > 0.02) row(c, "Winning margin " + lo + (hi === 1000 ? "+" : "-" + hi) + " (home)", null, "home", pH, null, { conf: confMk(c, pH, false), projected: Math.round(c.em * 10) / 10 });
      }
      for (const [lo, hi] of bks) {
        const pA = hi === 1000 ? Phi((-(lo - 1) - c.em) / c.sdM) : Phi((-(lo - 1) - c.em) / c.sdM) - Phi((-hi - c.em) / c.sdM);
        if (pA > 0.02) row(c, "Winning margin " + lo + (hi === 1000 ? "+" : "-" + hi) + " (away)", null, "away", pA, null, { conf: confMk(c, pA, false), projected: Math.round(c.em * 10) / 10 });
      }
      // 6) match scoring ranges (engine market): league-anchored buckets so
      // every league gets sensible ranges, and degenerate near-certain
      // buckets are dropped instead of printed as fake 99% predictions
      const lgAvg2 = c.lgAvg != null ? c.lgAvg : c.eTot;
      const tBks = [[0, lgAvg2 - 15], [lgAvg2 - 15, lgAvg2 + 15], [lgAvg2 + 15, 100000]];
      for (const [lo, hi] of tBks) {
        const p = Phi((hi - c.eTot) / c.sdT) - Phi((lo - c.eTot) / c.sdT);
        if (p > 0.05 && p < 0.9) row(c, "Match total " + (hi === 100000 ? Math.round(lgAvg2 + 15) + "+" : Math.round(lo) + "-" + Math.round(hi)), null, "range", p, null, { conf: confMk(c, p, false), projected: Math.round(c.eTot) });
      }
    }
    // 7) first-half totals
    if (c.halfOK && c.eHalf != null) {
      const fhRows = (xmByG[gid] || []).filter((r) => /^1st half (over|under)/i.test(r.market));
      for (const r of fhRows) {
        const lm = parseFloat((String(r.market).match(/([\d.]+)\s*pts/i) || [])[1]);
        if (!isFinite(lm)) continue;
        const isOver = /over/i.test(r.market);
        const pEng = Phi((c.eHalf - lm) / c.sdH);
        const opp = fhRows.find((o) => o !== r && (/over/i.test(o.market) !== isOver) && parseFloat((String(o.market).match(/([\d.]+)\s*pts/i) || [])[1]) === lm);
        const pOdd = opp ? (1 / r.odd) / ((1 / r.odd) + (1 / opp.odd)) : null;
        row(c, r.market, lm, isOver ? "over" : "under", isOver ? pEng : 1 - pEng, pOdd != null ? (isOver ? pOdd : 1 - pOdd) : null, { conf: "low", projected: Math.round(c.eHalf * 10) / 10, odd: r.odd });
      }
    }
    // 8) quarter totals carried from the existing quarter engine
    const q = qByG[gid];
    if (q && Array.isArray(q.quarters)) {
      q.quarters.forEach((qq, i) => {
        if (!qq || qq.pick == null || qq.base == null || qq.diff_sd == null) return;
        const pEng = Phi(Math.max(-3, Math.min(3, qq.diff_sd)));
        row(c, "Q" + (i + 1) + " total " + qq.base, qq.base, qq.pick, qq.pick === "over" ? pEng : 1 - pEng, null, { conf: qq.confidence || "low", projected: Math.round(qq.proj * 10) / 10 });
      });
    }
  }

  // safest picks: qualified selections with a real edge over the market (or
  // engine-only markets), ranked by probability then sample size
  const cands = [];
  for (const gid in out.games) {
    const e = out.games[gid];
    if (!e.qualified) continue;
    for (const m of e.markets || []) {
      if (m.p_blend == null || m.p_blend < 0.55 || m.p_blend > 0.92) continue;
      cands.push({ gid, match: e.teams.h + " vs " + e.teams.a, league: e.teams.league, market: m.market, selection: m.selection, probability: Math.round(m.p_blend * 100), confidence: m.confidence, odd: m.odd || null, engine_only: !!m.engine_only, n: e.risk.team_games });
    }
  }
  cands.sort((x, y) => y.probability - x.probability || y.n - x.n);
  out.safest = cands.slice(0, 12);
  out.counts = { stored_prior: priN, stored_cur: curN, priced_rows: rows.length, qualified: out.qualified, rejected: out.rejected, safest: out.safest.length };
  return out;
}
module.exports = { run, norm, Phi };
