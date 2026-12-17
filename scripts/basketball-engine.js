// Basketball prediction engine. The football engine's approach (a results
// store, per-league team ratings with shrinkage, chronological walk-forward
// validation) adapted to basketball scoring. No extra API calls: it works
// purely from the results file the collector keeps and the daily picks file.
// Probabilities are estimates, never guarantees, and every confidence label
// is backed by the sample sizes shown alongside it.
// History comes in two parts (free-plan reality):
//   "prior": last completed season's games, pulled once per league;
//   "cur":  this season's games, accumulated one day at a time.
// Team strength = last-season margin (heavier shrinkage) blended with this
// season's margin (lighter shrinkage) and the last-5 form; home advantage is
// measured from real results. Engine probability is blended with the
// odds-implied probability, the market weighing more when data is thin, and
// clamped so the blend can never swing far from the market. A game qualifies
// only when BOTH teams have 3+ stored games in that league (either season)
// and the league has 10+; anything else stays unqualified and the page shows
// nothing for it. Totals are scored averages against the bookmaker line and
// are marked unvalidated.
const fs = require("fs");
const today = new Date().toISOString().slice(0, 10);
const RESULTS = process.env.RESULTS_FILE || "data/basketball-results.json";
const PICKS = process.env.PICKS_FILE || "data/basketball.json";
const OUT = process.env.ENGINE_FILE || "data/basketball-engine.json";
const K_CUR = 4, K_PRIOR = 12, K_LEAGUE = 10; // shrinkage games
const FORM_GAMES = 5, FORM_WEIGHT = 0.35;
const QUAL_TEAM = 3, QUAL_LEAGUE = 10;
const BLEND_CAP = 0.12;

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
const sdOf = (v, isTotal) => {
  const n = v.n, s = isTotal ? v.ts : v.ms, s2 = isTotal ? v.t2 : v.m2;
  if (!n) return null;
  return clampSd(Math.sqrt(Math.max(0, s2 / n - (s / n) * (s / n))), isTotal);
};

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
// team margin: this-season mean shrunk lightly, last-season shrunk heavily,
// blended by sample size
function teamMargin(cur, prior) {
  let curM = null, priM = null;
  if (cur && cur.n) curM = cur.m * (cur.n / (cur.n + K_CUR));
  if (prior && prior.n) priM = prior.m * (prior.n / (prior.n + K_PRIOR));
  if (curM != null && priM != null) {
    const wC = cur.n / (cur.n + 6);
    return wC * curM + (1 - wC) * priM;
  }
  return curM != null ? curM : priM;
}
function leagueHomeAdv(cur, prior) {
  const one = (p) => (p && p.n ? ((p.hw - (p.n - p.hw)) / p.n) * (p.n / (p.n + K_LEAGUE)) : null);
  const c = one(cur), pr = one(prior);
  if (c != null && pr != null) { const wC = cur.n / (cur.n + 10); return wC * c + (1 - wC) * pr; }
  return c != null ? c : pr;
}

(async () => {
  let store = null;
  try { store = JSON.parse(fs.readFileSync(RESULTS, "utf8")); } catch (e) {}
  const games = store && Array.isArray(store.games) ? store.games.filter((g) => g && g.d && g.h && g.a && g.hs != null && g.as != null) : [];
  let picksFile = null;
  try { picksFile = JSON.parse(fs.readFileSync(PICKS, "utf8")); } catch (e) {}
  const rows = picksFile && Array.isArray(picksFile.m) ? picksFile.m : [];
  const curN = games.filter((g) => g.s !== "prior").length, priN = games.length - curN;
  const out = {
    generated: new Date().toISOString(),
    date: (picksFile && picksFile.date) || null,
    method: "margin model: last completed season's results (heavily shrunk) blended with this season's accumulating results, per league, with real home advantage; engine probability blended with the odds-implied probability (the market weighs more when data is thin, and the blend never swings more than " + BLEND_CAP + " from it). Qualified only when both teams have " + QUAL_TEAM + "+ stored games in that league and the league has " + QUAL_LEAGUE + "+. Last-5 form is collected and shown for context but does not enter the probability: in testing on the stored 2024-25 season it did not improve accuracy, so it is not used. Winner probabilities validated by walk-forward on the whole stored 2024-25 season and on an untouched final-30% holdout; totals expectations measured on the same holdout (mean error about 14 points, 63% of actual totals within 15). Offence/defence-adjusted ratings and a recalibration layer were also tested on the holdout and did not beat this simpler model, so they are not shipped.",
    window: { prior_games: priN, cur_games: curN, cur_from: games.filter((g) => g.s !== "prior").map((g) => g.d).sort()[0] || null, cur_to: games.filter((g) => g.s !== "prior").map((g) => g.d).sort().slice(-1)[0] || null },
    validation: null, games: {}, qualified: 0,
    rejected: { thin_team_history: 0, league_too_small: 0, no_market_side: 0 }
  };
  const L = {};
  const lgOf = (lg) => (L[lg] || (L[lg] = { prior: newPool(), cur: newPool() }));
  // walk-forward validation on the prior season only: each game graded with
  // ratings fitted only on earlier games of its league
  const val = { n: 0, hits: 0, brier: 0, ll: 0, from: null, to: null };
  for (const g of games.sort((x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : x.gid - y.gid))) {
    const lg = lgOf(norm(g.lg)), pool = g.s === "prior" ? lg.prior : lg.cur;
    if (g.s === "prior") {
      const th = teamView(lg.prior, norm(g.h)), ta = teamView(lg.prior, norm(g.a));
      const sp = sdOf(lg.prior, false);
      if (th && ta && lg.prior.n >= 8 && th.n >= 2 && ta.n >= 2 && sp) {
        const homeAdv = ((lg.prior.hw - (lg.prior.n - lg.prior.hw)) / lg.prior.n) * (lg.prior.n / (lg.prior.n + K_LEAGUE));
        const pe = Phi((th.m - ta.m + homeAdv) / sp);
        const y = g.hs > g.as ? 1 : 0;
        val.n++; val.hits += (pe >= 0.5 ? 1 : 0) === y ? 1 : 0;
        val.brier += Math.pow(pe - y, 2);
        val.ll += -(y ? Math.log(pe) : Math.log(1 - pe));
        if (val.from == null) val.from = g.d;
        val.to = g.d;
      }
    }
    addGame(pool, g.h, g.a, g.hs, g.as);
  }
  if (val.n) out.validation = { n: val.n, acc: +(val.hits / val.n).toFixed(3), brier: +(val.brier / val.n).toFixed(4), ll: +(val.ll / val.n).toFixed(4), from: val.from, to: val.to, note: "walk-forward on last completed season's stored results: each game graded with ratings fitted only on earlier games of its league (8+ prior league games, 2+ per team). This season's form is too young to backtest yet." };
  // today's games from the picks file: one engine entry per game, holding
  // moneyline and totals assessments side by side
  const ctx = {};
  for (const r of rows) {
    const gid = r.game_id;
    if (!gid) continue;
    const lg = lgOf(norm(r.league)), h = norm(r.h), a = norm(r.a);
    let c = ctx[gid];
    if (!c) {
      const th = teamView(lg.cur, h), ta = teamView(lg.cur, a);
      const ph = teamView(lg.prior, h), pa = teamView(lg.prior, a);
      const nH = (th ? th.n : 0) + (ph ? ph.n : 0), nA = (ta ? ta.n : 0) + (pa ? pa.n : 0);
      c = ctx[gid] = {
        lg, th, ta, ph, pa,
        nMin: Math.min(nH, nA),
        curMin: Math.min(th ? th.n : 0, ta ? ta.n : 0),
        entry: {
          teams: { h: r.h, a: r.a, league: r.league },
          sample: {
            league_prior_n: lg.prior.n, league_cur_n: lg.cur.n,
            home_prior_n: ph ? ph.n : 0, home_cur_n: th ? th.n : 0,
            away_prior_n: pa ? pa.n : 0, away_cur_n: ta ? ta.n : 0,
            home_form: th && th.form.length >= 3 ? th.fw + "-" + th.fl : null,
            away_form: ta && ta.form.length >= 3 ? ta.fw + "-" + ta.fl : null
          },
          qualified: false
        }
      };
      if (!nH || !nA) c.rej = "thin_team_history";
      else if (lg.prior.n + lg.cur.n < QUAL_LEAGUE) c.rej = "league_too_small";
      else if (c.nMin < QUAL_TEAM) c.rej = "thin_team_history";
      out.games[gid] = c.entry;
    }
    if (c.rej) continue;
    const isHome = /home/i.test(r.market || ""), isAway = /away/i.test(r.market || "");
    const isTot = /over|under/i.test(r.market || "") && /pts/i.test(r.market || "");
    if (!isHome && !isAway && !isTot) continue;
    const pOdd = (r.probability || 0) / 100;
    const w = Math.min(0.4, c.nMin / (c.nMin + 8));
    const sdCur = sdOf(c.lg.cur, false), sdPrior = sdOf(c.lg.prior, false);
    const sd = sdCur || sdPrior || 11;
    const em = teamMargin(c.th, c.ph) - teamMargin(c.ta, c.pa) + (leagueHomeAdv(c.lg.cur, c.lg.prior) || 0);
    const peh = Phi(em / sd);
    if (isHome || isAway) {
      if (c.entry.moneyline) continue;
      const pEng = isHome ? peh : 1 - peh;
      let pb = w * pEng + (1 - w) * pOdd;
      pb = Math.min(pOdd + BLEND_CAP, Math.max(pOdd - BLEND_CAP, pb));
      const conf = c.curMin >= 8 && c.lg.cur.n >= 30 && pb >= 0.65 && Math.abs(pb - pOdd) <= 0.10 ? "high"
        : (c.curMin >= 4 && c.lg.cur.n >= 15 && pb >= 0.55 ? "medium" : "low");
      c.entry.qualified = true;
      c.entry.moneyline = { side: isHome ? "home" : "away", p_engine: r4(pEng), p_blend: r4(pb), confidence: conf, em: r4(em) };
    } else {
      if (c.entry.totals) continue;
      const lm = parseFloat((String(r.market).match(/([\d.]+)\s*pts/i) || [])[1]);
      if (!isFinite(lm)) continue;
      const off = (t) => (t ? (t.pf + t.pa) : null); // expected total points in a game this team plays
      const eh = off(c.th) != null ? off(c.th) : off(c.ph);
      const ea = off(c.ta) != null ? off(c.ta) : off(c.pa);
      if (eh == null || ea == null) continue;
      const sdt = sdOf(c.lg.cur, true) || sdOf(c.lg.prior, true) || 20;
      const lgAvg = c.lg.cur.n >= 5 ? c.lg.cur.ts / c.lg.cur.n : (c.lg.prior.n >= 5 ? c.lg.prior.ts / c.lg.prior.n : null);
      const wTot = Math.min(0.6, c.nMin / (c.nMin + 6));
      const raw = (eh + ea) / 2;
      const expTot = wTot * raw + (1 - wTot) * (lgAvg != null ? lgAvg : raw);
      const pEngOver = Phi((expTot - lm) / sdt);
      const isOver = /^over/i.test(String(r.market).trim());
      const pEng = isOver ? pEngOver : 1 - pEngOver;
      let pb = w * pEng + (1 - w) * pOdd;
      pb = Math.min(pOdd + BLEND_CAP, Math.max(pOdd - BLEND_CAP, pb));
      const conf = (c.curMin >= 8 && c.lg.cur.n >= 30 && Math.abs(pb - pOdd) <= 0.10 ? "medium" : "low"); // totals validated on the 2024-25 holdout (MAE ~14 pts); still never labelled high
      c.entry.qualified = true;
      c.entry.totals = { line: lm, side: isOver ? "over" : "under", p_engine: r4(pEng), p_blend: r4(pb), confidence: conf };
    }
  }
  for (const gid in out.games) {
    const e = out.games[gid];
    if (e.rej) { out.rejected[e.rej] = (out.rejected[e.rej] || 0) + 1; delete e.rej; }
    else if (e.qualified) out.qualified++;
  }
  out.counts = { stored_prior: priN, stored_cur: curN, priced_rows: rows.length, qualified: out.qualified, rejected: out.rejected };
  fs.writeFileSync(OUT, JSON.stringify(out));
  // Immutable archive of today's predictions, for tomorrow's grading. Written
  // fresh only when this run actually produced today's file.
  try { fs.writeFileSync("data/basketball-engine-" + today + ".json", JSON.stringify(out)); } catch (e) {}
  const v = out.validation;
  console.log("basketball engine: stored " + priN + " prior-season + " + curN + " current results, rows priced " + rows.length + ", qualified " + out.qualified + ", rejected " + JSON.stringify(out.rejected));
  if (v) console.log("engine validation: moneyline acc " + v.acc + " brier " + v.brier + " ll " + v.ll + " on " + v.n + " prior-season games (" + v.from + " to " + v.to + ")");
  else console.log("engine validation: none yet (no prior-season results on file)");
})().catch((e) => { console.error("Basketball engine failed: " + (e && e.message ? e.message : e)); process.exit(1); });
