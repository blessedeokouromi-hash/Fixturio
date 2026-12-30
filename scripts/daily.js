const fs = require("fs");
// Extra markets (team shots/corners/cards, half-based markets, 1 Up):
// model-only probabilities with their sample sizes, never invented.
const marketsExtra = require("./markets-extra");
try { const _xd = marketsExtra.load(); marketsExtra._set(marketsExtra.halvesIndex(_xd.days), marketsExtra.statsIndex(_xd.stats)); }
catch (e) { console.log("Extra markets disabled: " + e.message); }

// Scoreline fallback: used only when all.json has no entry for a match. It fits
// a Dixon-Coles Poisson to the blended 1X2 probabilities and picks the modal
// scoreline for the top outcome. The nightly model in all.js already produces a
// deterministic scoreline from its own matrix, so this path rarely runs.
function fact(n){ let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; }
function dcCells(lh, la, RHO){
  const N = 6, ph = [], pa = [];
  for (let i = 0; i < N; i++){ ph[i] = Math.exp(-lh) * Math.pow(lh, i) / fact(i); pa[i] = Math.exp(-la) * Math.pow(la, i) / fact(i); }
  const cells = [];
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++){
    let p = ph[i] * pa[j];
    if (i === 0 && j === 0) p *= 1 - lh * la * RHO;
    else if ((i === 0 && j === 1) || (i === 1 && j === 0)) p *= 1 + RHO;
    else if (i === 1 && j === 1) p *= 1 - RHO;
    cells.push({ i: i, j: j, w: Math.max(0, p) });
  }
  return cells;
}
function fitScore(ph, pd, pa){
  const RHO = 0;
  let best = null;
  for (let hi = 3; hi <= 72; hi++){
    const lh = hi / 20;
    for (let ai = 3; ai <= 72; ai++){
      const la = ai / 20;
      const cs = dcCells(lh, la, RHO);
      let h = 0, d = 0, aw = 0;
      for (const c of cs){ if (c.i > c.j) h += c.w; else if (c.i === c.j) d += c.w; else aw += c.w; }
      const err = (h - ph) * (h - ph) + (d - pd) * (d - pd) + (aw - pa) * (aw - pa);
      if (!best || err < best.err) best = { err: err, lh: lh, la: la };
    }
  }
  return best;
}
function lcg(seed){ let s = (seed % 2147483647) || 1; return function(){ s = s * 48271 % 2147483647; return s / 2147483647; }; }
function get12(list){
  const g = k => { const x = list.find(y => y.market === k); return x ? x.prob : null; };
  const h = g("Home win"), d = g("Draw"), aw = g("Away win");
  return h != null && d != null && aw != null ? [h, d, aw] : null;
}
function pickScore(id, ph, pd, pa){
  if (!(ph > 0 && pd > 0 && pa > 0) || ph + pd + pa > 1.05) return null;
  const f = fitScore(ph, pd, pa);
  if (!f) return null;
  const cells = dcCells(f.lh, f.la, -0.10);
  const top = ph >= pd && ph >= pa ? "H" : (pa >= ph && pa >= pd ? "A" : "D");
  const clear = Math.max(ph, pd, pa) >= 0.5;
  let pool = cells.filter(c => (c.i > c.j ? "H" : (c.i === c.j ? "D" : "A")) === top);
  if (!clear) pool = cells.slice();
  pool.sort((x, y) => y.w - x.w);
  pool = pool.slice(0, 12);
  const rnd = lcg(id);
  let total = 0; for (const c of pool) total += c.w;
  let r = rnd() * total, pick = pool[0];
  for (const c of pool){ r -= c.w; if (r <= 0){ pick = c; break; } }
  return { s: pick.i + "-" + pick.j, st: pool.slice(0, 3).map(c => c.i + "-" + c.j).join(", ") };
}

// Provider: KickoffAPI (Hobby free plan, 100 requests/day, 60/min). Its v2
// API mirrors the old provider's shape ({data, meta}) but with string ids
// (fx_, lg_, tm_) and no country on the league object. normalizeFixture()
// below lifts each fixture into the nesting the rest of the pipeline reads
// (fixture/league/teams/goals/score), so d0.json and the site keep their shape.
// Odds pricing switched to api-sports (API_FOOTBALL_KEY) on 2026-12-01:
// d0.json now carries api-sports fixture ids (the day list is fetched by
// scripts/matches.js from v3.football.api-sports.io), so the per-fixture
// odds call lines up 1:1 and no KickoffAPI quota is spent on pricing.
// KickoffAPI stays wired as the fallback provider.
const KEY = process.env.KICKOFF_KEY;
const AFK = process.env.API_FOOTBALL_KEY;
// Priority slate as api-sports league ids (the day list now comes from
// scripts/matches.js on api-sports, so the KickoffAPI lg_ ids no longer
// match). Verified against the provider's own league catalog on 2026-12-01:
// 39/40 England, 140 Spain, 135 Italy, 78 Germany, 61 France, 2/3/848 UEFA,
// 88 NL, 94 PT, 144 BE, 203 TR, 253 US, 71 Brazil, 128 Argentina, 179 Scotland,
// 10 friendlies, 12 CAF, 17 AFC, 200 Morocco, 113 SE, 103 NO, 400 GR.
const TOP = [39,140,135,78,61,2,3,848,40,88,94,144,203,253,71,128,179,10,12,17,200,113,103,400];
// The provider's league catalog leaves country blank on several of these;
// filled from known fact so cards and the acca country caps keep working.
const COUNTRY = {
  "lg_9ed0aeddf5af56ff": "World", "lg_d548b10a0b846982": "Europe", "lg_9ec1b71fa4b99c77": "Europe",
  "lg_28c51d9d71e82d0e": "Europe", "lg_c1958bd7ffe641c1": "Africa", "lg_cd2f59fab77d5926": "Europe",
  "lg_5c84052c0556ae36": "Europe", "lg_49706223160bbba4": "England", "lg_477d5ab0437209c9": "Spain",
  "lg_2a010108fe26cce9": "Italy", "lg_242d3c36bb1e0f35": "Germany", "lg_444b286b0830664e": "France",
  "lg_05f16e4f2064c8ce": "Netherlands", "lg_2d153f23d90cbbb0": "Portugal", "lg_e118c1784a5aceb5": "Belgium",
  "lg_c6314f9aec1b777c": "Turkey", "lg_168c94663224007f": "England", "lg_1e51e3f4f7834cf3": "United States",
  "lg_19ea1e91cf55c8bd": "Brazil", "lg_50630ddbf289249a": "Argentina", "lg_d854bc4a19b6a17f": "Scotland",
  "lg_b66c59f83ce7c4a0": "Africa", "lg_cc7f8f775eb01b5d": "Europe", "lg_83d5ddf4dfef1a5b": "International",
  "lg_8910e22501241de0": "Africa"
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(path) {
  const r = await fetch("https://api.kickoffapi.com/api/v2" + path,
    { headers: { "x-api-key": KEY } });
  const d = await r.json();
  await sleep(1200);
  if (!r.ok || (d && d.error)) {
    const msg = (d && (d.message || d.error))
      || (r.status === 429 ? "rate limit reached" : "HTTP " + r.status);
    return { errors: { message: msg } };
  }
  return { response: d && d.data !== undefined ? d.data : d, errors: {} };
}

// Odds from api-sports v3, same provider the day list comes from. The free
// plan also caps requests per minute (10/min), so the spacing is wide enough
// for the whole pricing loop to stay inside it, and a limit error waits out
// one retry before the run gives up: a per-minute cap clears itself, only a
// daily exhaustion does not.
async function oddsAf(path) {
  const once = async () => {
    const r = await fetch("https://v3.football.api-sports.io" + path,
      { headers: { "x-apisports-key": AFK } });
    const d = await r.json();
    await sleep(7000);
    return d;
  };
  let d = await once();
  const errs = JSON.stringify((d && d.errors) || {});
  if (errs.includes("limit") || errs.includes("quota")) {
    await sleep(20000);
    d = await once();
  }
  return d;
}

// api-sports v3 nests odds per fixture as {league, fixture, bookmakers:
// [{id,name,bets:[{id,name,values}]}]}; the rest of this script reads the
// flat one-row-per-market shape, so lift it back (verified live 2026-12-01
// on fixture 1557491: William Hill, bet 1 Match Winner 2.30/3.40/2.90).
function afRows(od) {
  const rows = od.response || [];
  const out = [];
  rows.forEach(r => {
    if (!r || !Array.isArray(r.bookmakers)) return;
    (r.bookmakers || []).forEach(bm => {
      if (!bm || bm.id == null) return;
      (bm.bets || []).forEach(b => {
        if (!b || b.id == null || !Array.isArray(b.values)) return;
        out.push({ bookmaker: bm, betType: { id: b.id, name: b.name }, betTypeId: b.id, values: b.values });
      });
    });
  });
  return out;
}

function normalizeFixture(f) {
  return {
    fixture: { id: f.id, date: f.date, status: f.status },
    league: { id: f.league.id, name: f.league.name, season: f.league.season,
      country: f.league.country || COUNTRY[f.league.id] || "",
      logo: "https://images.kickoffapi.com/images/leagues/" + f.league.id + ".webp?format=webp" },
    teams: { home: f.home, away: f.away },
    goals: { home: f.score.home, away: f.score.away },
    score: { fulltime: { home: f.score.home, away: f.score.away }, halftime: f.score.halftime }
  };
}

function twoWay(bet, k1, k2) {
  if (!bet) return null;
  const o = {};
  (bet.values || []).forEach(v => { o[v.value] = parseFloat(v.odd); });
  if (!(o[k1] > 1 && o[k2] > 1)) return null;
  const x = 1 / o[k1], y = 1 / o[k2];
  return [x / (x + y), y / (x + y)];
}

// KickoffAPI odds come back as one flat row per market per bookmaker
// ({bookmaker, betType, betTypeId, values}); the betType ids keep the old
// numbering the markets code reads (1 Match Winner, 5 Goals Over/Under,
// 8 Both Teams Score), so rows are grouped per bookmaker into that shape.
function pickBets(od) {
  const rows = od.response || [];
  const byBm = {};
  rows.forEach(r => {
    if (!r || !r.bookmaker || !r.betType || !Array.isArray(r.values)) return;
    const k = r.bookmaker.id;
    byBm[k] = byBm[k] || { id: r.bookmaker.id, name: r.bookmaker.name, bets: [] };
    byBm[k].bets.push({ id: r.betTypeId, name: r.betType.name, values: r.values });
  });
  const bms = Object.values(byBm);
  const bm = bms.find(b => (b.bets || []).some(x => x.id === 1)) || bms[0];
  return bm ? (bm.bets || []) : [];
}

// Lean odds-only market entries for the wider priced pool: the three 1X2
// prices and the over/under 2.5 line, read straight out of the league-level
// response we already fetched. The site uses these for its odds-based score
// chips; no probabilities travel with them because all.json carries those.
function pxMarkets(bets) {
  const w = bets.find(b => b.id === 1), v1 = {};
  if (w) (w.values || []).forEach(v => { v1[v.value] = parseFloat(v.odd); });
  const ou = bets.find(b => b.id === 5), v5 = {};
  if (ou) (ou.values || []).forEach(v => { v5[v.value] = parseFloat(v.odd); });
  const out = [];
  if (v1.Home > 1) out.push({ market: "Home win", odd: v1.Home, kind: "single" });
  if (v1.Draw > 1) out.push({ market: "Draw", odd: v1.Draw, kind: "single" });
  if (v1.Away > 1) out.push({ market: "Away win", odd: v1.Away, kind: "single" });
  if (v5["Over 2.5"] > 1) out.push({ market: "Over 2.5 goals", odd: v5["Over 2.5"], kind: "single" });
  if (v5["Under 2.5"] > 1) out.push({ market: "Under 2.5 goals", odd: v5["Under 2.5"], kind: "single" });
  return out;
}

// Market probabilities for one match. The model (q, from all.json) and the
// bookmakers (bets) are blended where both have a view: 60% model, 40% market,
// each market's odds margin removed before blending. Matches with no odds at
// all are priced model-only, flagged by modelOnly.
function analyze(q, bets, leagueName) { const _leagueName = leagueName; 
  const mh = q ? q.h / 100 : null, md = q ? q.d / 100 : null, ma = q ? q.a / 100 : null;
  const mo = q ? q.o / 100 : null; // over 2.5 from the model
  const mb = q ? q.b / 100 : null; // both teams to score, yes

  const w = bets.find(b => b.id === 1);
  const o1 = {};
  if (w) (w.values || []).forEach(v => { o1[v.value] = parseFloat(v.odd); });
  const has1 = o1.Home > 1 && o1.Draw > 1 && o1.Away > 1;
  let ih, ix, ia;
  if (has1) {
    ih = 1 / o1.Home; ix = 1 / o1.Draw; ia = 1 / o1.Away;
    const t = ih + ix + ia; ih /= t; ix /= t; ia /= t;
  }
  const ou = twoWay(bets.find(b => b.id === 5), "Over 2.5", "Under 2.5");
  const bt = twoWay(bets.find(b => b.id === 8), "Yes", "No");
  const anyOdds = has1 || ou || bt;

  let src, modelOnly = false;
  if (mh != null && anyOdds) src = "our score model blended with bookmaker odds";
  else if (mh != null) { src = "our score model, built from recent results"; modelOnly = true; }
  else if (has1) src = "bookmaker odds blended with form data";
  else src = "form and statistics data";

  // Blend rule: where the model and the market both have a view, the model
  // leads but the market keeps a say. Where they disagree by more than 25
  // points the data is unreliable for that market, so it is marked skip and
  // never chosen as a pick.
  const entry = (market, kind, mp, ip) => {
    if (mp == null && ip == null) return null;
    const prob = mp != null && ip != null ? 0.6 * mp + 0.4 * ip : (mp != null ? mp : ip);
    const skip = mp != null && ip != null && Math.abs(mp - ip) > 0.25;
    return { market, kind, prob, skip };
  };
  // Markets the model can price on its own, straight from the goal-expectation
  // grid the score model uses, with no odds needed: team totals, handicaps and
  // first-half lines (first half modelled as about 45% of full-time goals).
  const gridMkts = (() => {
    if (!(q && q.x > 0 && q.y > 0)) return [];
    const N = 9;
    const pois = (lam, k) => { let p = Math.exp(-lam); for (let i = 1; i <= k; i++) p *= lam / i; return p; };
    const mk = (lh, la) => { const g = []; let tot = 0; for (let i = 0; i <= N; i++) { g[i] = []; for (let j = 0; j <= N; j++) { g[i][j] = pois(lh, i) * pois(la, j); tot += g[i][j]; } } for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) g[i][j] /= tot; return g; };
    const sm = (g, f) => { let s = 0; for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) if (f(i, j)) s += g[i][j]; return s; };
    const g = mk(q.x, q.y);
    // First-half goal share comes from real half-time records for the
    // league when enough are on file (about 45% of goals historically);
    // otherwise the flat 45% fallback stands.
    const hshare = marketsExtra.leagueShare ? marketsExtra.leagueShare(_leagueName, 0.45) : 0.45;
    const hg = mk(q.x * hshare, q.y * hshare);
    const out = [];
    const add = (market, v) => { const e = entry(market, "single", v, null); if (e) out.push(e); };
    add("Home team over 0.5 goals", sm(g, (i) => i > 0));
    add("Home team over 1.5 goals", sm(g, (i) => i > 1));
    add("Home team under 1.5 goals", sm(g, (i) => i < 2));
    add("Away team over 0.5 goals", sm(g, (i, j) => j > 0));
    add("Away team over 1.5 goals", sm(g, (i, j) => j > 1));
    add("Away team under 1.5 goals", sm(g, (i, j) => j < 2));
    add("Handicap home -1.5", sm(g, (i, j) => i - j >= 2));
    add("Handicap away -1.5", sm(g, (i, j) => j - i >= 2));
    add("First half home", sm(hg, (i, j) => i > j));
    add("First half draw", sm(hg, (i, j) => i === j));
    add("First half away", sm(hg, (i, j) => i < j));
    add("First half over 0.5", sm(hg, (i, j) => i + j > 0.5));
    add("First half under 0.5", sm(hg, (i, j) => i + j < 0.5));
    add("First half over 1.5", sm(hg, (i, j) => i + j > 1.5));
    add("First half under 1.5", sm(hg, (i, j) => i + j < 1.5));
    return out;
  })();
  const list = [
    entry("Home win", "single", mh, has1 ? ih : null),
    entry("Draw", "single", md, has1 ? ix : null),
    entry("Away win", "single", ma, has1 ? ia : null),
    entry("Double chance 1X (home or draw)", "dc", mh != null ? mh + md : null, has1 ? ih + ix : null),
    entry("Double chance X2 (away or draw)", "dc", mh != null ? md + ma : null, has1 ? ix + ia : null),
    entry("Double chance 12 (no draw)", "dc", mh != null ? mh + ma : null, has1 ? ih + ia : null),
    entry("Over 2.5 goals", "single", mo, ou ? ou[0] : null),
    entry("Under 2.5 goals", "single", mo != null ? 1 - mo : null, ou ? ou[1] : null),
    entry("Both teams to score", "single", mb, bt ? bt[0] : null),
    entry("Both teams not to score", "single", mb != null ? 1 - mb : null, bt ? bt[1] : null)
  ].filter(Boolean).concat(gridMkts);

  // Keep the raw odds we already fetched, so the site can flag value picks
  // (our probability clearly above what the odds imply) without new API calls.
  const o = {};
  bets.forEach(b => (b.values || []).forEach(v => { if (v && v.value && parseFloat(v.odd) > 1) o[v.value] = parseFloat(v.odd); }));
  const KEYMAP = {
    "Home win": "Home", "Away win": "Away", "Draw": "Draw",
    "Over 2.5 goals": "Over 2.5", "Under 2.5 goals": "Under 2.5",
    "Both teams to score": "Yes", "Both teams not to score": "No",
    "Double chance 1X (home or draw)": "Home/Draw",
    "Double chance X2 (away or draw)": "Draw/Away",
    "Double chance 12 (no draw)": "Home/Away"
  };
  list.forEach(x => { if (KEYMAP[x.market] && o[KEYMAP[x.market]]) x.odd = o[KEYMAP[x.market]]; });
  // Guard: when the two-way odds for a market were missing the disagreement
  // check never ran, and a nonsense price can ride along (a 65% chance tagged
  // with a 4.8 price). If the attached odds imply a very different chance than
  // the blended probability, trust neither and mark the market skip.
  list.forEach(x => {
    if (x.skip || !(x.odd > 1)) return;
    if (Math.abs(x.prob - 1 / x.odd) > 0.25) x.skip = true;
  });
  return { src, list, modelOnly };
}

function reason(m) {
  const f = m.form && m.form.home && m.form.away
    ? " Recent form: " + m.home + " " + m.form.home + " vs " + m.away + " " + m.form.away + "."
    : "";
  return "Based on " + m.src + "." + f;
}

(async () => {
  const date = new Date().toISOString().slice(0, 10);
  let fx, freshList = false;
  try {
    const f = JSON.parse(fs.readFileSync("data/d0.json", "utf8"));
    if (f.date === date && f.response) fx = { response: f.response };
  } catch (e) {}
  if (!fx) {
    fx = await api("/fixtures?date=" + date);
    freshList = true;
    if (Array.isArray(fx.response)) fx.response = fx.response.map(normalizeFixture);
  }
  if (fx.errors && Object.keys(fx.errors).length) {
    const msg = JSON.stringify(fx.errors);
    if (/request limit|rate/i.test(msg)) {
      console.log("API quota reached, keeping the existing picks. They rebuild on the next run: " + msg);
      return;
    }
    console.error(msg);
    process.exit(1);
  }
  // Fresh provider fetch: persist the whole day's list so the wide pool below
  // and the site's matches feed both read today's fixtures (the old match-list
  // step no longer runs against the suspended provider).
  if (freshList) {
    try {
      fs.writeFileSync("data/d0.json", JSON.stringify({ date, response: fx.response }));
      console.log("Saved " + fx.response.length + " today fixtures to data/d0.json");
    } catch (e) { console.log("d0.json write skipped: " + e.message); }
  }
  const rank = m => { const i = TOP.indexOf(m.league.id); return i === -1 ? 99 : i; };
  const cands = (fx.response || [])
    .filter(m => m.fixture.status.short === "NS" && !/\bU\s?(1[5-9]|2[0-3])\b|youth|reserve/i.test(m.teams.home.name + " " + m.teams.away.name + " " + m.league.name))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 16);

  let pred = null;
  try {
    const pj = JSON.parse(fs.readFileSync("all.json", "utf8"));
    if (pj && pj.date === date && pj.m) pred = pj.m;
  } catch (e) {}

  // Odds are priced per fixture: one /odds?fixture=<id> call per featured
  // match. The league-level variant (one call per league, shared by the slate
  // and the wider acca pool) is gone: probed live on 2026-11-26, the odds
  // endpoint rejects current-season league queries on the free plan with
  // "Free plans do not have access to this season, try from 2022 to 2024",
  // which burned a call per league for nothing (both Nov 26 builds came back
  // with zero prices). Per-fixture odds DO work on the free plan. The cap is a
  // safety ceiling for the daily quota. The old per-fixture /predictions
  // calls stay gone: the nightly model in all.json covers every fixture.
  let fixOddsLeft = 20;

  const matches = [];
  for (const c of cands) {
    let bets = null;
    if (fixOddsLeft > 0) {
      fixOddsLeft--;
      let od = null;
      if (AFK) {
        od = await oddsAf("/odds?fixture=" + c.fixture.id);
        const errs = JSON.stringify((od && od.errors) || {});
        if (errs.includes("limit") || errs.includes("quota")) {
          console.log("API quota reached mid-run, keeping the existing picks.");
          break;
        }
        if (od && od.response && od.response.length && (!od.errors || !Object.keys(od.errors).length)) {
          bets = pickBets({ response: afRows(od) });
        } else if (od && od.errors && Object.keys(od.errors).length) {
          console.log("Odds unavailable for fixture " + c.fixture.id + " (api-sports): " + errs + "; trying the fallback provider");
          od = null;
        }
        // An empty api-sports response just means the fixture is unpriced;
        // no fallback call is spent on it.
      }
      if (!bets && !AFK) {
        od = await api("/odds?fixture=" + c.fixture.id);
        const emsg = JSON.stringify(od.errors || {});
        if (emsg.includes("limit") || emsg.includes("quota")) {
          console.log("API quota reached mid-run, keeping the existing picks.");
          break;
        }
        if (od.errors && Object.keys(od.errors).length) {
          console.log("Odds unavailable for fixture " + c.fixture.id + ": " + emsg);
        } else {
          bets = pickBets(od);
        }
      } else if (!bets && od === null) {
        // api-sports errored: one fallback try. A quota error on the fallback
        // must not abort a run the primary provider is serving fine.
        const od2 = await api("/odds?fixture=" + c.fixture.id);
        const emsg2 = JSON.stringify(od2.errors || {});
        if (od2.errors && Object.keys(od2.errors).length) {
          console.log("Fallback odds unavailable for fixture " + c.fixture.id + ": " + emsg2);
        } else {
          bets = pickBets(od2);
        }
      }
    }
    const q = pred && pred[c.fixture.id];
    if (!q && !bets) {
      // No model entry and no odds: keep a stub so the slate stays whole.
      matches.push({
        id: c.fixture.id, league: c.league.name, country: c.league.country,
        kickoff: c.fixture.date, home: c.teams.home.name, away: c.teams.away.name,
        src: "form and statistics data", form: null, form5: null,
        cs: null, sTop: null, why: null, markets: [],
        n: null, dataQ: "unknown", cupish: false, modelOnly: true, csProb: null, csList: null
      });
      continue;
    }
    const a = analyze(q, bets || [], c.league.name);
    try { a.list = a.list.concat(marketsExtra.compute(c.teams.home.name, c.teams.away.name, c.league.name)); } catch (e) {}
    const fh = q && q.form ? String(q.form.h || "").replace(/ /g, "") : null;
    const fa = q && q.form ? String(q.form.a || "").replace(/ /g, "") : null;
    // Form as a share of points from the stored last five (3 for a win, 1 for
    // a draw), shown the same way the old comparison figure was.
    const pct = s => {
      if (!s || !s.length) return null;
      const w = s.split("W").length - 1, d = s.split("D").length - 1;
      return Math.round((3 * w + d) / (3 * s.length) * 100) + "%";
    };
    const pv = get12(a.list);
    const os = q ? null : (pv ? pickScore(c.fixture.id, pv[0], pv[1], pv[2]) : null);
    matches.push({
      id: c.fixture.id,
      league: c.league.name,
      country: c.league.country,
      kickoff: c.fixture.date,
      home: c.teams.home.name,
      away: c.teams.away.name,
      src: a.src,
      form: fh || fa ? { home: pct(fh), away: pct(fa) } : null,
      form5: { h: fh, a: fa },
      cs: q ? q.s : (os ? os.s : null),
      sTop: q ? q.st : (os ? os.st : null),
      csProb: q ? q.csP : null,
      csList: q ? q.csList : null,
      why: q ? q.why : null,
      n: q ? q.n : null,
      dataQ: q ? (q.q || "unknown") : "unknown",
      cupish: q ? !!q.cupish : false,
      modelOnly: !!a.modelOnly,
      markets: a.list.map(x => ({
        market: x.market,
        prob: Math.round(x.prob * 1000) / 1000,
        kind: x.kind,
        odd: x.odd || null,
        skip: !!x.skip,
        n: x.n || null,
        note: x.note || null,
        tag: x.tag || null
      }))
    });
  }
  if (matches.length < 2) { console.error("Not enough matches"); process.exit(1); }

  // Wider pool: every other fixture today in the leagues we follow. League-level
  // odds are unavailable on the free plan (see above), so these are kept as
  // model-only entries so the picks list never loses them, they just carry no
  // prices.
  let wideMatches = [];
  try {
    const d0 = JSON.parse(fs.readFileSync("data/d0.json", "utf8"));
    const todayFixtures = (d0.response || []).filter(f => f.league && TOP.includes(f.league.id));
    const featuredIds = new Set(matches.map(m => m.id));
    const byLeague = {};
    todayFixtures.forEach(f => { (byLeague[f.league.id] = byLeague[f.league.id] || []).push(f); });
    wideMatches = [];
    for (const lid of Object.keys(byLeague)) {
      // League-level odds are unavailable on the free plan (see above), so
      // wide-pool entries stay model-only until the plan is ever upgraded.
      const oddsByFixture = {};
      for (const f of byLeague[lid]) {
        if (featuredIds.has(f.fixture.id)) continue;
        if (f.fixture.status && f.fixture.status.short !== "NS") continue;
        const q = pred && pred[f.fixture.id];
        if (!q) continue;
        const bets = oddsByFixture[f.fixture.id];
        const a = analyze(q, bets || [], f.league.name);
        try { a.list = a.list.concat(marketsExtra.compute(f.teams.home.name, f.teams.away.name, f.league.name)); } catch (e) {}
        wideMatches.push({
          id: f.fixture.id, league: f.league.name, country: f.league.country,
          kickoff: f.fixture.date, home: f.teams.home.name, away: f.teams.away.name,
          src: a.src, form: null,
          form5: q.form || null,
          cs: q.s || null, sTop: q.st || null, csProb: q.csP || null, csList: q.csList || null,
          why: q.why || null,
          n: q.n || null, dataQ: q.q || "unknown", cupish: !!q.cupish,
          modelOnly: !!a.modelOnly,
          markets: a.list.map(x => ({ market: x.market, prob: Math.round(x.prob * 1000) / 1000, kind: x.kind, odd: x.odd || null, skip: !!x.skip, n: x.n || null, note: x.note || null, tag: x.tag || null })),
          wide: true
        });
      }
    }
    console.log("Wide pool: added " + wideMatches.length + " matches beyond the featured slate (" + wideMatches.filter(m => m.modelOnly).length + " model-only).");
  } catch (e) { console.log("Wide acca pool skipped: " + (e && e.message ? e.message : e)); }

  // Priced extras (odds chips for wide-pool matches) relied on league-level
  // odds responses, which the free plan does not return for the current
  // season. Featured matches are priced per-fixture instead; px stays an
  // empty list so daily.json keeps its shape.
  const px = [];

  // The full candidate pool: featured matches plus every other fixture,
  // so the Top 15 and the acca both shop the whole day, lower leagues included.
  const poolMatches = matches.concat(wideMatches);

  // Confidence cap by how much data stands behind the match. A match built on
  // very little history, or a cup or friendly where form means less, cannot
  // claim the same certainty as a well-sampled league game. These caps are
  // provisional until the calibration stage tunes them against real results.
  const capFor = m => {
    let cap = 90;
    if (m.dataQ === "thin") cap = 82;
    if (m.dataQ === "very-thin") cap = 70;
    if (m.cupish) cap = Math.min(cap, 82);
    return cap;
  };

  // Confidence calibration, learned from the graded history (190 settled
  // picks, Nov 13-27): picks the app displayed at 50-59% actually won 44% of
  // them, 60-69% claims won 50%, while claims of 70% and up tracked what they
  // promised (77%, 83% and 95%). So a raw model probability below 70% is
  // scaled by 0.78 before it is displayed or used to select picks, which
  // brings the low bands in line with what the engine really delivers. The
  // thin-data caps then apply on top, exactly as before.
  const calib = p => (p < 0.70 ? p * 0.78 : p);

  // ---- Top 10, picked by the Universal engine ----
  // The picks list now comes from the engine's own output (universal-preds.json,
  // written earlier in this build): only markets the engine's chronological
  // backtest validates. High-confidence picks first, ranked by validated hit
  // rate then calibrated probability; any remainder after the High tier is
  // filled with the best Medium picks, each labelled with its tier and record.
  // If the engine file is missing or stale, the previous builder below runs
  // instead, so the list is never empty.
  let engineRecs = [];
  let enginePicks = [];
  try {
    const up = JSON.parse(fs.readFileSync("data/universal-preds.json", "utf8"));
    if (up && up.date === date && up.picks) {
      // TODAY ONLY: the board must never carry a match that kicks off
      // after today. Tomorrow picks graded void in the tracker (no result
      // exists yet when the next morning's build grades them), and they
      // crowded out today's real matches. Kickoff date must equal the
      // build date; the fallback pool below is already d0.json (today).
      const recs = Object.values(up.picks).filter(r => r.best && ((r.ko || r.kd || "") + "").slice(0, 10) === date);
      const rank = r => { const b = r.best, c = b.confidence || {}; return [(c.label === "High" ? 0 : 1), -(c.tier || 0), -b.p_adj]; };
      recs.sort((a, b) => { const ka = rank(a), kb = rank(b); for (let i = 0; i < 3; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i]; return 0; });
      engineRecs = recs;
      // Publication bar: a pick goes on the board only when its calibrated
      // confidence is 70% or better. The graded history (228 settled picks,
      // Nov 8 - Dec 6) shows displayed 50-69% picks win exactly 50% of them:
      // coin flips dressed as predictions. Anything below the bar stays on the
      // match page as context, never on the picks list.
      enginePicks = recs.map(r => {
        const b = r.best, c = b.confidence || {}, sm = r.sample || {};
        return {
          fixture: r.id, match: r.nm[0] + " vs " + r.nm[1], market: b.sel,
          probability: Math.round(b.p_adj * 100),
          confidence: c.label || null,
          validated: c.tier != null ? Math.round(c.tier * 100) : null,
          validated_n: c.validated_n || null,
          reason: "", cs: null, odd: null, value: false,
          kickoff: r.ko, league: r.ln || r.lg, country: r.cn || "",
          dataQ: (sm.home_n || 0) >= 3 && (sm.away_n || 0) >= 3 ? "ok" : "thin",
          cupish: false, modelOnly: false, engine: true, sample: sm
        };
      }).filter(p => p.probability >= 70).slice(0, 10);
      const banker = enginePicks.find(p => p.confidence === "High" && p.probability >= 75);
      if (banker) banker.banker = true;
    }
  } catch (e) {}
  let diverse, summary;
  if (enginePicks.length) {
    diverse = enginePicks;
    summary = "Picked by the Universal engine: only markets its chronological backtest validates, ranked by confidence tier. Percentages are calibrated on real results. Estimates, not guarantees.";
  } else {
  const picks = [];
  poolMatches.forEach(m => {
    // Best market first: rank every market by blended probability, ignore the
    // ones the model and the odds disagree on, and hold picks to a 70%
    // calibrated floor so coin-flip markets never become recommendations
    // (the graded history shows displayed 50-69% picks win exactly 50%).
    // A match with no market above the bar contributes no pick at all.
    if (!(m.markets || []).length) return;
    const trivial = x => /over 0\.5|under 0\.5|first half/i.test(x.market);
    let ranked = m.markets.filter(x => !x.skip && !x.tag && !trivial(x)).sort((x, y) => y.prob - x.prob);
    if (!ranked.length) ranked = m.markets.filter(x => !x.skip).sort((x, y) => y.prob - x.prob);
    const usable = ranked.filter(x => calib(x.prob) >= 0.70);
    if (!usable.length) return;
    const best = usable[0];
    // Second choice: the best other market on the same match, so a card never
    // repeats the one market the model happens to like everywhere that day.
    const second = usable.find(x => x !== best && !x.tag && x.market !== best.market)
      || usable.find(x => x !== best && x.kind === "single");
    const chosen = [best];
    if (second) chosen.push(second);
    chosen.forEach(c => picks.push({
      fixture: m.id,
      match: m.home + " vs " + m.away,
      market: c.market,
      probability: Math.round(Math.min(capFor(m), calib(c.prob) * 100)),
      reason: m.why || reason(m),
      cs: m.cs,
      odd: c.odd || null,
      value: !!(c.odd && c.prob * c.odd >= 1.08),
      kickoff: m.kickoff,
      league: m.league,
      country: m.country,
      dataQ: m.dataQ,
      cupish: !!m.cupish,
      modelOnly: !!m.modelOnly
    }));
  });
  // Rank by the best chance per unit of odds, so safe picks with real prices
  // lead the list and the safer-but-tiny markets no longer crowd out the
  // higher-odds ones. Picks without odds fall back to raw probability.
  const valScore = p => (p.odd > 1 ? Math.log(p.probability / 100) / Math.log(p.odd) : p.probability / 100);
  picks.sort((a, b) => valScore(b) - valScore(a));
  // Market diversity: no single market name may hold more than three of the
  // day's picks. The Nov 27 list put 10 of 15 picks on "Away team under 1.5
  // goals" and the Nov 28 list all 15 on "Double chance 12", which reads to
  // users as the engine stuck in a rut. The cap keeps the top three by value
  // score for each market and lets the rest of the list spread.
  const famCount = {};
  diverse = [];
  for (const p of picks) {
    if ((famCount[p.market] || 0) >= 3) continue;
    famCount[p.market] = (famCount[p.market] || 0) + 1;
    diverse.push(p);
  }

  // The banker: the day's most confident pick, tagged only when it is a real
  // banker (75% or better) AND the match has enough stored data behind it.
  // Otherwise no banker is shown that day.
  const bankerPick = diverse.filter(p => p.probability >= 75 && p.dataQ === "ok" && !p.cupish).sort((a, b) => b.probability - a.probability)[0];
  if (bankerPick) bankerPick.banker = true;
    summary = "Ranked by the best chance per unit of odds, from every league we follow. Safer picks with bigger prices lead the list, so always check the market before you decide.";
  }



  // Acca of the day: predicted on its own, never lifted from the Top 15 or
  // any other ranked list. Every priced match of the day (the featured slate
  // plus the wider pool) offers its markets here, and the builder chooses legs
  // with two passes of its own: chance per unit of odds, and pure safety. It
  // caps how many legs one league (2) or country (4) can hold so the slip is
  // not stacked on a single competition, refuses near-dead prices below 1.12,
  // and keeps the slip whose legs are jointly most likely to land with total
  // odds between 20 and 50. A shorter slip falls back to the same independent
  // pool, never the picks list. Every leg needs odds, so the market checks
  // every leg; the thin-data confidence cap keeps weak-data legs modest.
  // Acca of the day: legs come from the Universal engine's own picks where a
  // price exists for that exact market, so the slip rides the same validated,
  // calibrated probabilities the Top 10 shows. Engine candidates lead (High
  // tier, then validated hit rate, then calibrated chance); if the engine file
  // is missing or no engine pick carries a usable price, the previous
  // pool-based builder below runs instead.
  const engKey = sel => { const s2 = String(sel || "").toLowerCase();
    if (s2 === "btts yes") return "bothteamstoscore";
    if (s2 === "btts no") return "bothteamsnotoscore";
    if (s2 === "home or draw") return "homeordraw";
    if (s2 === "draw or away" || s2 === "away or draw") return "draworaway";
    if (s2 === "home or away") return "doublechance12";
    let mv = s2.match(/^over ([0-9.]+)/); if (mv) return "over" + mv[1] + "goals";
    mv = s2.match(/^under ([0-9.]+)/); if (mv) return "under" + mv[1] + "goals";
    return s2.replace(/[^a-z0-9.]/g, "");
  };
  const pricedKey = mk => { const s2 = String(mk || "").toLowerCase().replace(/[^a-z0-9.]/g, "");
    if (s2.includes("bothteamsnotoscore")) return "bothteamsnotoscore";
    if (s2.includes("bothteamstoscore")) return "bothteamstoscore";
    if (s2.includes("homeordraw")) return "homeordraw";
    if (s2.includes("draworaway") || s2.includes("awayordraw")) return "draworaway";
    if (s2.includes("nodraw") || s2.includes("homeoraway") || s2.includes("doublechance12")) return "doublechance12";
    return s2; };
  let candAcca = [];
  const byId = {};
  poolMatches.forEach(m => { if (m.markets) byId[m.id] = m; });
  engineRecs.slice(0, 40).forEach(r => {
    const m = byId[r.id]; if (!m) return;
    const want = engKey(r.best.sel);
    const x = (m.markets || []).find(x => !x.skip && x.odd >= 1.12 && !/over 0\.5|under 0\.5|first half/i.test(x.market) && pricedKey(x.market) === want);
    if (!x) return;
    candAcca.push({ fixture: m.id, match: m.home + " vs " + m.away, market: x.market, odd: x.odd, probability: Math.round(r.best.p_adj * 100), kickoff: m.kickoff, league: m.league, country: m.country, dataQ: m.dataQ, confidence: r.best.confidence ? r.best.confidence.label : null, validated: r.best.confidence && r.best.confidence.tier != null ? Math.round(r.best.confidence.tier * 100) : null });
  });
  // The full priced pool (every priced leg of the day, thin-data caps and
  // calibration applied), used directly by the mid acca below so it never
  // depends on how many legs the engine's own best picks happen to supply.
  const allCands = () => {
    const out = [];
    poolMatches.forEach(m => {
      (m.markets || []).forEach(x => {
        if (x.skip || !(x.odd >= 1.12) || /over 0\.5|under 0\.5|first half/i.test(x.market)) return;
        // Fallback legs carry the same thin-data cap as the old picks: a leg
        // built on little history shows its capped confidence, and the slip's
        // joint chance is computed from those capped numbers.
        const prob = Math.min(capFor(m), Math.round(calib(x.prob) * 100));
        if (prob < 55) return;
        out.push({ fixture: m.id, match: m.home + " vs " + m.away, market: x.market, odd: x.odd, probability: prob, kickoff: m.kickoff, league: m.league, country: m.country, dataQ: m.dataQ });
      });
    });
    return out;
  };
  if (!candAcca.length) candAcca = allCands();
  const valS = p => Math.log(p.probability / 100) / Math.log(p.odd);
  const buildSlip = order => {
    const seenF = {}, seenLg = {}, seenCt = {}, seenMk = {};
    const legs = [];
    let total = 1;
    for (const p of order) {
      if (legs.length >= 14) break;
      if (seenF[p.fixture]) continue;
      if ((seenMk[p.market] || 0) >= 3) continue;
      if ((seenLg[p.league] || 0) >= 2) continue;
      if ((seenCt[p.country] || 0) >= 4) continue;
      const nt = total * p.odd;
      if (nt > 50) continue;
      legs.push(p);
      seenF[p.fixture] = 1;
      seenMk[p.market] = (seenMk[p.market] || 0) + 1;
      seenLg[p.league] = (seenLg[p.league] || 0) + 1;
      seenCt[p.country] = (seenCt[p.country] || 0) + 1;
      total = nt;
      if (total >= 20) break;
    }
    if (legs.length < 2) return null;
    return { legs, total, hit: legs.reduce((t, l) => t * (l.probability / 100), 1) };
  };
  const byValue = candAcca.slice().sort((a, b) => valS(b) - valS(a));
  const bySafety = candAcca.slice().sort((a, b) => (b.probability - a.probability) || (valS(b) - valS(a)));
  let accaBest = null;
  for (const order of [byValue, bySafety]) {
    const s = buildSlip(order);
    if (s && s.total >= 20) {
      const better = !accaBest
        || s.hit > accaBest.hit * 1.005
        || (s.hit >= accaBest.hit * 0.995 && s.legs.length < accaBest.legs.length);
      if (better) accaBest = s;
    }
  }
  if (!accaBest) {
    // No 20-50 slip is reachable from today's priced pool. Build the strongest
    // mid acca instead of collapsing to a two-leg ~1.5 total: 3-5 legs, every
    // leg at least 65% model probability, total odds 2.00-8.00, joint win
    // chance first. Chosen from the same independent pool so the acca never
    // borrows the picks list.
    const pool = allCands().filter(p => p.probability >= 70)
      .sort((a, b) => b.probability - a.probability);
    const seenM = {};
    const uniqM = pool.filter(p => (seenM[p.fixture] ? false : (seenM[p.fixture] = 1, true))).slice(0, 12);
    const combos = [];
    const rec = (start, chosen, total, hit, lg, ct) => {
      if (chosen.length >= 3 && total >= 2 && total <= 8) combos.push({ legs: chosen.slice(), total, hit });
      if (chosen.length >= 5) return;
      for (let i = start; i < uniqM.length; i++) {
        const p = uniqM[i];
        const nt = total * p.odd;
        if (nt > 8) continue;
        if ((lg[p.league] || 0) >= 2) continue;
        if ((ct[p.country] || 0) >= 4) continue;
        chosen.push(p); lg[p.league] = (lg[p.league] || 0) + 1; ct[p.country] = (ct[p.country] || 0) + 1;
        rec(i + 1, chosen, nt, hit * p.probability / 100, lg, ct);
        lg[p.league]--; ct[p.country]--; chosen.pop();
      }
    };
    rec(0, [], 1, 1, {}, {});
    const good = combos.filter(c => c.hit >= 0.25)
      .sort((a, b) => (b.hit - a.hit) || (b.legs.length - a.legs.length));
    if (good.length) accaBest = good[0];
  }
  if (!accaBest) {
    // Last resort: the strongest short combination between 1.50 and 2.00.
    const short = allCands().slice().sort((a, b) => b.probability - a.probability).slice(0, 30);
    const seenS = {};
    const uniqShort = short.filter(p => (seenS[p.fixture] ? false : (seenS[p.fixture] = 1, true)));
    const consider = legs => {
      const total = legs.reduce((t, l) => t * l.odd, 1);
      if (total < 1.5 || total > 2.0) return;
      const hit = legs.reduce((t, l) => t * (l.probability / 100), 1);
      if (!accaBest || hit > accaBest.hit) accaBest = { legs, total, hit };
    };
    for (let i = 0; i < uniqShort.length; i++)
      for (let j = i + 1; j < uniqShort.length; j++) {
        consider([uniqShort[i], uniqShort[j]]);
        for (let k = j + 1; k < uniqShort.length; k++) consider([uniqShort[i], uniqShort[j], uniqShort[k]]);
      }
  }
  const mkLeg = p => ({ fixture: p.fixture, match: p.match, market: p.market, odd: p.odd, probability: p.probability, kickoff: p.kickoff, league: p.league, country: p.country, dataQ: p.dataQ });
  const acca = accaBest
    ? { legs: accaBest.legs.map(mkLeg), total: Math.round(accaBest.total * 100) / 100, chance: Math.round(accaBest.hit * 1000) / 10 }
    : null;
  // The confidence slip: the day's very safest legs stacked into one short
  // slip, from the same independent pool as the acca (never from the picks
  // list). Built to answer the long-odds lottery question head on: same
  // engine, two slips, both graded daily in public, and the record decides
  // which approach holds up. Each leg must clear a high probability bar and
  // the slip logs whatever total odds the safest legs actually give.
  const confOrder = () => allCands().slice()
    .sort((a, b) => (b.probability - a.probability) || (valS(b) - valS(a)));
  const buildConf = minProb => {
    const seenF = {}, seenLg = {}, seenCt = {};
    const legs = [];
    let total = 1;
    for (const p of confOrder()) {
      // Fewer legs is the whole point: each extra leg multiplies the risk, so
      // the slip stops as soon as the total odds clear 2.00 - the shortest
      // stack of the day's safest legs that still doubles the money.
      if (legs.length >= 6 || total >= 2 || p.probability < minProb) break;
      if (seenF[p.fixture]) continue;
      if ((seenLg[p.league] || 0) >= 2) continue;
      if ((seenCt[p.country] || 0) >= 4) continue;
      legs.push(p);
      seenF[p.fixture] = 1;
      seenLg[p.league] = (seenLg[p.league] || 0) + 1;
      seenCt[p.country] = (seenCt[p.country] || 0) + 1;
      total *= p.odd;
    }
    if (legs.length < 2) return null;
    return { legs, total, hit: legs.reduce((t, l) => t * (l.probability / 100), 1) };
  };
  const confBest = buildConf(70) || buildConf(65) || buildConf(60);
  const confAcca = confBest
    ? { legs: confBest.legs.map(mkLeg), total: Math.round(confBest.total * 100) / 100, chance: Math.round(confBest.hit * 1000) / 10 }
    : null;

  fs.writeFileSync("daily.json", JSON.stringify({
    date,
    generated: new Date().toISOString(),
    matches,
    px,
    picks: diverse.slice(0, 10),
    acca,
    confAcca,
    summary,
  }));
  console.log("Wrote " + matches.length + " matches");

  // Head-to-head history for the featured matches: five recent meetings per
  // match, one API request each, saved into all.json for the match pages.
  try {
    const aj = JSON.parse(fs.readFileSync("all.json", "utf8"));
    // Paused on the KickoffAPI switch: its h2h rows carry no team sides, so
    // the home/draw/away win counts cannot be split. Revisit with the model
    // stage, which reworks the match-page data anyway.
    if (false && aj && aj.date === date && aj.m) {
      const MO = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
      const fmt = d => { const D = new Date(d); return D.getUTCDate() + " " + MO[D.getUTCMonth()] + " " + D.getUTCFullYear(); };
      let got = 0;
      for (const c of cands) {
        const slot = aj.m[c.fixture.id];
        if (!slot || slot.h2h) continue;
        if (got >= 10) break;
        const hh = await api("/headtohead?h2h=" + c.teams.home.id + "-" + c.teams.away.id);
        if (hh.errors && Object.keys(hh.errors).length) { console.log("H2H stopped: " + JSON.stringify(hh.errors)); break; }
        const done = (hh.response || []).filter(x => x.fixture.status.short === "FT").slice(-5);
        if (!done.length) continue;
        const list = done.map(x => ({ d: fmt(x.fixture.date), sh: x.goals.home, sa: x.goals.away }));
        let hw = 0, dr = 0, aw = 0;
        done.forEach(x => {
          const thisHome = x.teams.home.id === c.teams.home.id;
          const gh = thisHome ? x.goals.home : x.goals.away, ga = thisHome ? x.goals.away : x.goals.home;
          if (gh > ga) hw++; else if (gh === ga) dr++; else aw++;
        });
        slot.h2h = { list, hw, dr, aw };
        got++;
      }
      if (got) {
        fs.writeFileSync("all.json", JSON.stringify(aj));
        console.log("H2H added for " + got + " matches");
      }
    }
  } catch (e) { console.log("H2H skipped: " + e.message); }
})();
