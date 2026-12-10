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
const norm = s => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
const normV = s => norm(s).replace(/^[0-9]+/, "").replace(/[0-9]+$/, "");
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
  // every market is derived from the same Dixon-Coles score matrix, so all
  // published probabilities stay internally consistent (stage-1 wider markets)
  let h=0,d=0,a=0,b=0,odd=0,eh1h=0,eh2h=0,eh1a=0,eh2a=0,hcs=0,acs=0,wtnh=0,wtna=0,xbh=0,xbd=0,xba=0,xnh=0,xnd=0,xna=0;
  const tot = {}, hx = [], ay = [];
  for (let x=0;x<=MAXG;x++) { hx.push(0); ay.push(0); }
  for (let x=0;x<=MAXG;x++) for (let y=0;y<=MAXG;y++) { const p=m[x][y];
    if (x>y) h+=p; else if (x===y) d+=p; else a+=p;
    if (x>0&&y>0) b+=p;
    if ((x+y)%2===1) odd+=p;
    hx[x]+=p; ay[y]+=p;
    const df=x-y;
    if (df>=2) eh1h+=p; if (df<=-2) eh1a+=p;
    if (df>=3) eh2h+=p; if (df<=-3) eh2a+=p;
    if (y===0) { hcs+=p; if (x>0) wtnh+=p; }
    if (x===0) { acs+=p; if (y>0) wtna+=p; }
    const g=x+y; tot[g]=(tot[g]||0)+p;
    if (x>0&&y>0) { if (x>y) xbh+=p; else if (x===y) xbd+=p; else xba+=p; }
    else { if (x>y) xnh+=p; else if (x===y) xnd+=p; else xna+=p; } }
  const line = t => { let s=0; for (const g in tot) if (+g>t) s+=tot[g]; return s; };
  const hline = t => { let s=0; for (let x=0;x<=MAXG;x++) if (x>t) s+=hx[x]; return s; };
  const aline = t => { let s=0; for (let y=0;y<=MAXG;y++) if (y>t) s+=ay[y]; return s; };
  const o05=line(0.5), o15=line(1.5), o25=line(2.5), o35=line(3.5), o45=line(4.5);
  const ho05=hline(0.5), ho15=hline(1.5), ao05=aline(0.5), ao15=aline(1.5);
  const pDNBH = (h+a) > 0 ? h/(h+a) : 0.5;
  return { pH:h, pD:d, pA:a,
    pO05:o05, pU05:1-o05, pO15:o15, pU15:1-o15, pO25:o25, pU25:1-o25, pO35:o35, pU35:1-o35, pO45:o45, pU45:1-o45,
    pBttsY:b, pBttsN:1-b, pDC1X:h+d, pDC12:h+a, pDCX2:d+a,
    pOdd:odd, pEven:1-odd,
    pHTO05:ho05, pHTU05:1-ho05, pHTO15:ho15, pHTU15:1-ho15,
    pATO05:ao05, pATU05:1-ao05, pATO15:ao15, pATU15:1-ao15,
    pDNBH:pDNBH, pDNBA:1-pDNBH,
    pEH1H:eh1h, pEH2H:eh2h, pEH1A:eh1a, pEH2A:eh2a,
    pHCS:hcs, pACS:acs, pWTNH:wtnh, pWTNA:wtna,
    pXBH:xbh, pXBD:xbd, pXBA:xba, pXNH:xnh, pXND:xnd, pXNA:xna,
    pEG0:tot[0]||0, pEG1:tot[1]||0, pEG2:tot[2]||0, pEG3:tot[3]||0, pEG4:tot[4]||0,
    pHEG0:hx[0], pHEG1:hx[1], pHEG2:hx[2], pHEG3:hx[3],
    pAEG0:ay[0], pAEG1:ay[1], pAEG2:ay[2], pAEG3:ay[3],
    pMG12:(tot[1]||0)+(tot[2]||0), pMG23:(tot[2]||0)+(tot[3]||0), pMG34:(tot[3]||0)+(tot[4]||0), pMG45:(tot[4]||0)+(tot[5]||0),
    pHMG12:hx[1]+hx[2], pHMG23:hx[2]+hx[3], pAMG12:ay[1]+ay[2], pAMG23:ay[2]+ay[3] };
}

// First-half matrix: the same Poisson model at half-time goal scale.
function matrix1(lh, la) {
  const cells = [];
  for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) cells.push({ i: i, j: j, p: pois(lh, i) * pois(la, j) });
  const tot = cells.reduce((s, c) => s + c.p, 0);
  cells.forEach(c => { c.p /= tot; });
  return cells;
}
function probs1(cells) {
  let h = 0, d = 0, a = 0, o05 = 0, o15 = 0;
  for (const c of cells) {
    if (c.i > c.j) h += c.p; else if (c.i === c.j) d += c.p; else a += c.p;
    if (c.i + c.j >= 1) o05 += c.p;
    if (c.i + c.j >= 2) o15 += c.p;
  }
  const dnb1 = (h + a) > 0 ? h / (h + a) : 0.5;
  return { p1H: h, p1D: d, p1A: a, p1O05: o05, p1U05: 1 - o05, p1O15: o15, p1U15: 1 - o15, p1DC1X: h + d, p1DC12: h + a, p1DCX2: d + a, p1DNBH: dnb1, p1DNBA: 1 - dnb1 };
}

// Second-half grid aggregates: same shape as probs1 plus totals 2.5, team
// totals, draw no bet and BTTS, all from one half's Poisson grid.
function probsH(cells) {
  let h=0,d=0,a=0,o05=0,o15=0,o25=0,hto=0,ato=0,bt=0;
  for (const c of cells) {
    if (c.i>c.j) h+=c.p; else if (c.i===c.j) d+=c.p; else a+=c.p;
    if (c.i+c.j>=1) o05+=c.p; if (c.i+c.j>=2) o15+=c.p; if (c.i+c.j>=3) o25+=c.p;
    if (c.i>=1) hto+=c.p; if (c.j>=1) ato+=c.p;
    if (c.i>0&&c.j>0) bt+=c.p;
  }
  const dnb=(h+a)>0?h/(h+a):0.5;
  return { p2H:h, p2D:d, p2A:a, p2DC1X:h+d, p2DC12:h+a, p2DCX2:d+a,
    p2O05:o05, p2U05:1-o05, p2O15:o15, p2U15:1-o15, p2O25:o25, p2U25:1-o25,
    p2HTO05:hto, p2ATO05:ato, p2DNBH:dnb, p2DNBA:1-dnb, p2Btts:bt };
}
// Halves-combination markets from the two half grids (independent halves,
// each Poisson): win either/both halves, highest scoring half for the match
// and for each team, BTTS per half.
function jointH(cells1, cells2) {
  let p1H=0,p1A=0,p2H=0,p2A=0,p1B=0,p2B=0;
  const t1=[],t2=[]; for(let i=0;i<13;i++){t1.push(0);t2.push(0);}
  for (const c of cells1) { t1[c.i+c.j]+=c.p; if(c.i>c.j)p1H+=c.p; if(c.i<c.j)p1A+=c.p; if(c.i>0&&c.j>0)p1B+=c.p; }
  for (const c of cells2) { t2[c.i+c.j]+=c.p; if(c.i>c.j)p2H+=c.p; if(c.i<c.j)p2A+=c.p; if(c.i>0&&c.j>0)p2B+=c.p; }
  let sh1=0, sh2=0;
  for (let g1=0;g1<13;g1++) { if(!t1[g1]) continue; let s=0; for (let g2=0;g2<g1;g2++) s+=t2[g2]; sh1+=t1[g1]*s; }
  for (let g2=0;g2<13;g2++) { if(!t2[g2]) continue; let s=0; for (let g1=0;g1<g2;g1++) s+=t1[g1]; sh2+=t2[g2]*s; }
  let hh1=0,hh2=0,ah1=0,ah2=0;
  for (const c of cells1) for (const c2 of cells2) {
    if (c.i>c2.i) hh1+=c.p*c2.p; else if (c.i<c2.i) hh2+=c.p*c2.p;
    if (c.j>c2.j) ah1+=c.p*c2.p; else if (c.j<c2.j) ah2+=c.p*c2.p;
  }
  return { weh_h:1-(1-p1H)*(1-p2H), weh_a:1-(1-p1A)*(1-p2A),
    wbh_h:p1H*p2H, wbh_a:p1A*p2A,
    hsh1:sh1, hsh2:sh2, hhsh1:hh1, hhsh2:hh2, ahsh1:ah1, ahsh2:ah2, p1B:p1B, p2B:p2B };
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
const THRESH = { "1X2": 0.55, "DC1X": 0.70, "DC12": 0.70, "DCX2": 0.70, "O1.5": 0.60, "O2.5": 0.60, "U2.5": 0.60, "U3.5": 0.60, "BTTS": 0.60,
  "O3.5": 0.62, "U1.5": 0.62, "U4.5": 0.62, "O4.5": 0.62,
  "HTO05": 0.72, "HTO15": 0.60, "HTU15": 0.62, "ATO05": 0.72, "ATO15": 0.60, "ATU15": 0.62,
  "ODD": 0.55, "EVEN": 0.55, "DNBH": 0.62, "DNBA": 0.62,
  "EH1H": 0.52, "EH1A": 0.52, "EH2H": 0.50, "EH2A": 0.50,
  "HCS": 0.55, "ACS": 0.55, "WTNH": 0.55, "WTNA": 0.55,
  "FH1X2": 0.55, "FHO05": 0.72, "FHU05": 0.72, "FHO15": 0.60, "FHU15": 0.62,
  "FHDC1X": 0.72, "FHDC12": 0.70, "FHDCX2": 0.72, // FH* = first-half markets, staged // DC keyed per selection: candidates carry DC1X/DC12/DCX2, the old "DC" key never matched so double chance could never publish; stage-1 wider markets each carry their own threshold
  // stage-3 second-half + halves-combo markets (SH*, WEH, WBH, HSH/HHS/AHS, FBTS/SBTS)
  "SH1X2": 0.55, "SHDC1X": 0.72, "SHDC12": 0.70, "SHDCX2": 0.72,
  "SHO05": 0.72, "SHU05": 0.72, "SHO15": 0.60, "SHU15": 0.62, "SHO25": 0.60, "SHU25": 0.60,
  "SHHTO05": 0.72, "SHATO05": 0.72, "SHDNBH": 0.62, "SHDNBA": 0.62, "FHDNBH": 0.62, "FHDNBA": 0.62,
  "WEH": 0.70, "WBH": 0.40, "HSH": 0.62, "HHS": 0.62, "AHS": 0.62, "FBTS": 0.60, "SBTS": 0.60,
  // stage-4 full-time combo markets from the same score matrix
  "XBTTS": 0.62, "XNO": 0.62, "EG": 0.62, "HEG": 0.62, "AEG": 0.62, "MG": 0.62, "HMG": 0.62, "AMG": 0.62 };

(async () => {
  const td = JSON.parse(fs.readFileSync("teamdata.json", "utf8"));
  const all = JSON.parse(fs.readFileSync(fs.existsSync("all.json") ? "all.json" : "data/all.json", "utf8"));
  const dates = Object.keys(td.days).sort();
  const storeDays = dates.length, storeLast = dates[dates.length - 1];
  const staleDays = Math.max(0, Math.round((new Date(all.date + "T00:00:00Z") - new Date(storeLast + "T00:00:00Z")) / 864e5));
  const stale = staleDays > 10;

  // first-half goal share: HT goals as a fraction of FT goals, fitted only from
  // stored matches that carry real half-time scores; shrunk toward the 45%
  // football-wide prior and updated only with matches already graded, so the
  // walk-forward stays honest
  const HT_PRIOR = 0.45, HT_K = 150, HT_LG_K = 40;
  const htAcc = {}; // state key -> { ht, ft }
  let gHT = 0, gFT = 0;
  const shareFor = slug => {
    const l = htAcc[slug];
    if (l && l.ft >= HT_LG_K) {
      const g = (gHT + HT_PRIOR * HT_K) / (gFT + HT_K);
      return Math.min(0.58, Math.max(0.30, (l.ht + g * HT_LG_K) / (l.ft + HT_LG_K)));
    }
    return Math.min(0.58, Math.max(0.30, (gHT + HT_PRIOR * HT_K) / (gFT + HT_K)));
  };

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
  // provider renames shift over time ("FC Schalke 04" vs stored "FC Schalke"),
  // so a fixture whose exact name sits in no kept branch gets one second chance:
  // the same branch lookup under a digits-stripped key, never for reserve teams
  const stateKeyV = (slug, h, a) => {
    const co = keptTeam[slug];
    if (!co) return null;
    const res = t => { const n = norm(t); if (co[n]) return co[n]; const v = normV(t); return v !== n && !isReserve(n) ? (co[v] || null) : null; };
    const kH = res(h), kA = res(a);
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
    // stage-1 wider markets: every score-derived market graded from the same matrix
    const binW = [
      ["O3.5", P.pO35, hs + as > 3.5], ["U1.5", P.pU15, hs + as < 1.5], ["U4.5", P.pU45, hs + as < 4.5], ["O4.5", P.pO45, hs + as > 4.5],
      ["HTO05", P.pHTO05, hs > 0.5], ["HTO15", P.pHTO15, hs > 1.5], ["HTU15", P.pHTU15, hs < 1.5],
      ["ATO05", P.pATO05, as > 0.5], ["ATO15", P.pATO15, as > 1.5], ["ATU15", P.pATU15, as < 1.5],
      ["ODD", P.pOdd, (hs + as) % 2 === 1], ["EVEN", P.pEven, (hs + as) % 2 === 0],
      ["EH1H", P.pEH1H, hs - as >= 2], ["EH1A", P.pEH1A, as - hs >= 2],
      ["EH2H", P.pEH2H, hs - as >= 3], ["EH2A", P.pEH2A, as - hs >= 3],
      ["HCS", P.pHCS, as === 0], ["ACS", P.pACS, hs === 0],
      ["WTNH", P.pWTNH, hs > 0 && as === 0], ["WTNA", P.pWTNA, as > 0 && hs === 0]
    ];
    for (const [key, p, y] of binW) {
      for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
      bin(key, p, y ? 1 : 0);
    }
    // stage-4 full-time combo markets from the same score matrix: 1X2 & BTTS,
    // exact goals, multigoals (validated like every other market)
    const binC = [
      ["XBTTS", P.pXBH, hs > as && hs > 0 && as > 0], ["XBTTS", P.pXBD, hs === as && hs > 0 && as > 0], ["XBTTS", P.pXBA, hs < as && hs > 0 && as > 0],
      ["XNO", P.pXNH, hs > as && !(hs > 0 && as > 0)], ["XNO", P.pXND, hs === as && !(hs > 0 && as > 0)], ["XNO", P.pXNA, hs < as && !(hs > 0 && as > 0)],
      ["EG", P.pEG0, hs + as === 0], ["EG", P.pEG1, hs + as === 1], ["EG", P.pEG2, hs + as === 2], ["EG", P.pEG3, hs + as === 3], ["EG", P.pEG4, hs + as === 4],
      ["HEG", P.pHEG0, hs === 0], ["HEG", P.pHEG1, hs === 1], ["HEG", P.pHEG2, hs === 2], ["HEG", P.pHEG3, hs === 3],
      ["AEG", P.pAEG0, as === 0], ["AEG", P.pAEG1, as === 1], ["AEG", P.pAEG2, as === 2], ["AEG", P.pAEG3, as === 3],
      ["MG", P.pMG12, hs + as >= 1 && hs + as <= 2], ["MG", P.pMG23, hs + as >= 2 && hs + as <= 3],
      ["MG", P.pMG34, hs + as >= 3 && hs + as <= 4], ["MG", P.pMG45, hs + as >= 4 && hs + as <= 5],
      ["HMG", P.pHMG12, hs >= 1 && hs <= 2], ["HMG", P.pHMG23, hs >= 2 && hs <= 3],
      ["AMG", P.pAMG12, as >= 1 && as <= 2], ["AMG", P.pAMG23, as >= 2 && as <= 3]
    ];
    for (const [key, p, y] of binC) {
      for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
      bin(key, p, y ? 1 : 0);
    }
    // draw no bet: graded on non-draws only (a draw refunds the stake)
    if (hs !== as) {
      for (const [key, p, y] of [["DNBH", P.pDNBH, hs > as], ["DNBA", P.pDNBA, hs < as]]) {
        for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
        bin(key, p, y ? 1 : 0);
      }
    }
  }

  // first-half + second-half + halves-combo markets: graded only on stored
  // matches with real half-time scores; second-half goals = full-time minus
  // half-time, so every graded row is a real observed split
  function gradeHT(slug, P1, P2, J, hhs, has, hs, as, d) {
    if (P1) for (const r of [["FH1X2","1H Home",P1.p1H,hhs>has],["FH1X2","1H Draw",P1.p1D,hhs===has],["FH1X2","1H Away",P1.p1A,hhs<has],["FHDC1X","1H 1X",P1.p1DC1X,hhs>=has],["FHDC12","1H 12",P1.p1DC12,hhs!==has],["FHDCX2","1H 2X",P1.p1DCX2,hhs<=has]]) if (valRows.length < 40000) valRows.push({d:d,m:r[0],s:r[1],p:+r[2].toFixed(3),y:r[3]?1:0});
    const s1 = mk("FH1X2"), l1 = lmk(slug, "FH1X2");
    for (const s of [s1, l1]) {
      s.n++;
      const y = { H: hhs > has ? 1 : 0, D: hhs === has ? 1 : 0, A: hhs < has ? 1 : 0 };
      const b = Math.pow(P1.p1H - y.H, 2) + Math.pow(P1.p1D - y.D, 2) + Math.pow(P1.p1A - y.A, 2);
      s.brier += b; s.ll += -Math.log(Math.max(y.H ? P1.p1H : y.D ? P1.p1D : P1.p1A, 1e-12));
      if ((y.H && P1.p1H >= P1.p1A) || (y.A && P1.p1A > P1.p1H) || (y.D && P1.p1D > P1.p1H && P1.p1D >= P1.p1A)) s.hits++;
    }
    for (const [key, p, y] of [["FHO05", P1.p1O05, hhs + has > 0.5], ["FHU05", P1.p1U05, hhs + has < 0.5], ["FHO15", P1.p1O15, hhs + has > 1.5], ["FHU15", P1.p1U15, hhs + has < 1.5]]) {
      for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
      bin(key, p, y ? 1 : 0);
    }
    for (const [key, p, y] of [["FHDC1X", P1.p1DC1X, hhs >= has], ["FHDC12", P1.p1DC12, hhs !== has], ["FHDCX2", P1.p1DCX2, hhs <= has]]) {
      for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
    }
    const s2h = hs - hhs, s2a = as - has;
    const s2 = mk("SH1X2"), l2 = lmk(slug, "SH1X2");
    for (const s of [s2, l2]) {
      s.n++;
      const y = { H: s2h > s2a ? 1 : 0, D: s2h === s2a ? 1 : 0, A: s2h < s2a ? 1 : 0 };
      const b = Math.pow(P2.p2H - y.H, 2) + Math.pow(P2.p2D - y.D, 2) + Math.pow(P2.p2A - y.A, 2);
      s.brier += b; s.ll += -Math.log(Math.max(y.H ? P2.p2H : y.D ? P2.p2D : P2.p2A, 1e-12));
      if ((y.H && P2.p2H >= P2.p2A) || (y.A && P2.p2A > P2.p2H) || (y.D && P2.p2D > P2.p2H && P2.p2D >= P2.p2A)) s.hits++;
    }
    const bin2 = [
      ["SHDC1X", P2.p2DC1X, s2h >= s2a], ["SHDC12", P2.p2DC12, s2h !== s2a], ["SHDCX2", P2.p2DCX2, s2h <= s2a],
      ["SHO05", P2.p2O05, s2h + s2a > 0.5], ["SHU05", P2.p2U05, s2h + s2a < 0.5],
      ["SHO15", P2.p2O15, s2h + s2a > 1.5], ["SHU15", P2.p2U15, s2h + s2a < 1.5],
      ["SHO25", P2.p2O25, s2h + s2a > 2.5], ["SHU25", P2.p2U25, s2h + s2a < 2.5],
      ["SHHTO05", P2.p2HTO05, s2h > 0.5], ["SHATO05", P2.p2ATO05, s2a > 0.5],
      ["WEH", J.weh_h, (hhs > has) || (s2h > s2a)], ["WBH", J.wbh_h, (hhs > has) && (s2h > s2a)],
      ["FBTS", J.p1B, hhs > 0 && has > 0], ["SBTS", J.p2B, s2h > 0 && s2a > 0]
    ];
    for (const [key, p, y] of bin2) {
      for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
      bin(key, p, y ? 1 : 0);
    }
    // away side of the halves-combo pair, graded symmetrically
    for (const [key, p, y] of [["WEH", J.weh_a, (hhs < has) || (s2h < s2a)], ["WBH", J.wbh_a, (hhs < has) && (s2h < s2a)]]) {
      for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
    }
    if (s2h !== s2a) for (const [key, p, y] of [["SHDNBH", P2.p2DNBH, s2h > s2a], ["SHDNBA", P2.p2DNBA, s2h < s2a]]) {
      for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
    }
    if (hhs !== has) for (const [key, p, y] of [["FHDNBH", P1.p1DNBH, hhs > has], ["FHDNBA", P1.p1DNBA, hhs < has]]) {
      for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
    }
    // highest scoring half: graded only on halves that actually differ
    if (hhs + has !== s2h + s2a) for (const [key, p, y] of [["HSH", J.hsh1, hhs + has > s2h + s2a], ["HSH", J.hsh2, s2h + s2a > hhs + has]]) {
      for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
    }
    if (hhs !== s2h) for (const [key, p, y] of [["HHS", J.hhsh1, hhs > s2h], ["HHS", J.hhsh2, s2h > hhs]]) {
      for (const s of [mk(key), lmk(slug, key)]) { s.n++; s.brier += Math.pow(p - (y ? 1 : 0), 2); s.ll += -(y ? Math.log(Math.max(p, 1e-12)) : Math.log(Math.max(1 - p, 1e-12))); if ((p >= 0.5) === y) s.hits++; }
    }
    if (has !== s2a) for (const [key, p, y] of [["AHS", J.ahsh1, has > s2a], ["AHS", J.ahsh2, s2a > has]]) {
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
      if (st.n >= 5) {
        const lp = lambdas(st, norm(m[1]), norm(m[2]));
        if (lp) {
          const Pf = probs(matrix(lp.lh, lp.la));
          grade(key, Pf, m[3], m[4], d);
          if (m[5] != null && m[6] != null) {
            const sh = shareFor(key);
            const c1 = matrix1(lp.lh * sh, lp.la * sh), c2 = matrix1(lp.lh * (1 - sh), lp.la * (1 - sh));
            gradeHT(key, probs1(c1), probsH(c2), jointH(c1, c2), m[5], m[6], m[3], m[4], d);
          }
        }
      }
    }
    for (const m of td.days[d]) { const key = stateKey(m[0], m[1], m[2]); if (key) addMatch(L[key], m[1], m[2], m[3], m[4]); }
    for (const m of td.days[d]) if (m[5] != null && m[6] != null) { const k2 = stateKey(m[0], m[1], m[2]); if (!k2) continue; const g = m[5] + m[6], f = m[3] + m[4]; gHT += g; gFT += f; const acc = htAcc[k2] || (htAcc[k2] = { ht: 0, ft: 0 }); acc.ht += g; acc.ft += f; }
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
  // global team-history fallback: when a team has too few matches under one
  // competition's slug (cup and group stages play few games per slug inside a
  // 45-day window), estimate its attack/defence from every stored match it
  // played in any competition. Real stored matches only, never invented.
  // Identity-colliding slugs contribute only matches whose two teams sit in the
  // same kept branch, and team names that appear under more than one branch are
  // left out, so cross-country name collisions can never merge two real teams.
  const nameBranch = {};
  for (const slug in keptTeam) for (const t in keptTeam[slug]) (nameBranch[t] = nameBranch[t] || new Set()).add(keptTeam[slug][t]);
  const ambiguousName = new Set();
  for (const t in nameBranch) if (nameBranch[t].size > 1) ambiguousName.add(t);
  const G = newState();
  const gm = [];
  for (const d of dates) for (const m of td.days[d]) {
    if (m[3] == null || m[4] == null) continue;
    if (colliding.has(norm(m[0]))) {
      if (!stateKey(m[0], m[1], m[2])) continue;
      const hN = norm(m[1]), aN = norm(m[2]);
      if (ambiguousName.has(hN) || ambiguousName.has(aN)) continue;
    }
    gm.push([m[1], m[2], m[3], m[4]]);
    addMatch(G, m[1], m[2], m[3], m[4]);
  }
  // relaxed-name aliases: providers rename teams over time ("1899 Hoffenheim"
  // vs "Hoffenheim", "FC Schalke 04" vs "Schalke"), so the same matches are also
  // indexed under a digits-stripped key, but only where that key cannot belong
  // to two different teams.
  const owners = {};
  for (const k in G.T) { const v = normV(k); (owners[v] = owners[v] || new Set()).add(k); }
  for (const [h, a, hs, as] of gm) {
    const hk = norm(h), ak = norm(a);
    if (hk === normV(hk) && ak === normV(ak)) continue;
    const hv = normV(hk), av = normV(ak);
    if ((owners[hv] && owners[hv].size > 1) || (owners[av] && owners[av].size > 1)) continue;
    addMatch(G, hv, av, hs, as);
  }

  // today's predictions
  const picks = {}, rejected = { league_too_small: 0, thin_team_history: 0, league_baseline_outlier: 0, identity_excluded: 0 };
  let withPick = 0, matched = 0;
  for (const fid in all.m) {
    const r = all.m[fid], nm = r.nm || [];
    if (nm.length !== 2) continue;
    const lg = norm(r.lg || "");
    let stKey = stateKey(lg, nm[0], nm[1]);
    if (!stKey && keptTeam[lg]) stKey = stateKeyV(lg, nm[0], nm[1]);
    const st = stKey ? L[stKey] : null;
    const kd = r.kd || "";
    const meta = m0[fid] || slugMap[lg] || {};
    if (kd && kd < all.date) continue;
    if (keptTeam[lg] && !stKey) { rejected.identity_excluded++; continue; }
    if (!st || st.n < 5) { rejected.league_too_small++; continue; }
    let lp = lambdas(st, norm(nm[0]), norm(nm[1])), lpSrc = "league";
    if (!lp) {
      const rg = ratings(G), thG = rg.R[norm(nm[0])] || rg.R[normV(nm[0])], taG = rg.R[norm(nm[1])] || rg.R[normV(nm[1])];
      if (thG && taG && thG.n >= 3 && taG.n >= 3) {
        lp = { lh: Math.min(4.5, Math.max(0.2, st.avgHome * thG.att * taG.def)),
               la: Math.min(4.5, Math.max(0.2, st.avgAway * taG.att * thG.def)),
               thN: thG.n, taN: taG.n, avgGoals: (st.hg + st.ag) / st.n,
               avgHome: st.hg / st.n, avgAway: st.ag / st.n, src: "global" };
        lpSrc = "global";
      }
    }
    if (!lp) { rejected.thin_team_history++; continue; }
    if (!(lp.avgGoals >= 1.2 && lp.avgGoals <= 6.5 && lp.avgHome >= 0.2 && lp.avgAway >= 0.2)) { rejected.league_baseline_outlier++; continue; }
    matched++;
    const P = probs(matrix(lp.lh, lp.la));
    const sh1 = shareFor(stKey);
    const c1 = matrix1(lp.lh * sh1, lp.la * sh1), c2 = matrix1(lp.lh * (1 - sh1), lp.la * (1 - sh1));
    const P1 = probs1(c1), P2 = probsH(c2), J = jointH(c1, c2);
    const probs4 = {};
    for (const k in P) probs4[k] = +P[k].toFixed(4);
    const cands = [
      { m: "1X2", sel: "Home win", p: P.pH, t: "1X2" }, { m: "1X2", sel: "Draw", p: P.pD, t: "1X2" }, { m: "1X2", sel: "Away win", p: P.pA, t: "1X2" },
      { m: "DC", sel: "Home or draw", p: P.pDC1X, t: "DC1X" }, { m: "DC", sel: "Home or away", p: P.pDC12, t: "DC12" }, { m: "DC", sel: "Draw or away", p: P.pDCX2, t: "DCX2" }, // stage: DC publishes now (validated 0.70 threshold, calibration-weighted like goal lines)
      { m: "O/U", sel: "Over 1.5", p: P.pO15, t: "O1.5" }, { m: "O/U", sel: "Over 2.5", p: P.pO25, t: "O2.5" },
      { m: "O/U", sel: "Under 2.5", p: P.pU25, t: "U2.5" }, { m: "O/U", sel: "Under 3.5", p: P.pU35, t: "U3.5" },
      // stage-1 wider markets: same score matrix, threshold-gated, published as alternates (never the headline pick)
      { m: "O/U", sel: "Over 3.5", p: P.pO35, t: "O3.5", w: 1 }, { m: "O/U", sel: "Under 1.5", p: P.pU15, t: "U1.5", w: 1 },
      { m: "O/U", sel: "Under 4.5", p: P.pU45, t: "U4.5", w: 1 }, { m: "O/U", sel: "Over 4.5", p: P.pO45, t: "O4.5", w: 1 },
      { m: "TT", sel: "Home over 0.5", p: P.pHTO05, t: "HTO05", w: 1 }, { m: "TT", sel: "Home over 1.5", p: P.pHTO15, t: "HTO15", w: 1 }, { m: "TT", sel: "Home under 1.5", p: P.pHTU15, t: "HTU15", w: 1 },
      { m: "TT", sel: "Away over 0.5", p: P.pATO05, t: "ATO05", w: 1 }, { m: "TT", sel: "Away over 1.5", p: P.pATO15, t: "ATO15", w: 1 }, { m: "TT", sel: "Away under 1.5", p: P.pATU15, t: "ATU15", w: 1 },
      { m: "OE", sel: "Odd goals", p: P.pOdd, t: "ODD", w: 1 }, { m: "OE", sel: "Even goals", p: P.pEven, t: "EVEN", w: 1 },
      { m: "DNB", sel: "Home (no draw)", p: P.pDNBH, t: "DNBH", w: 1 }, { m: "DNB", sel: "Away (no draw)", p: P.pDNBA, t: "DNBA", w: 1 },
      { m: "EH", sel: "Home -1", p: P.pEH1H, t: "EH1H", w: 1 }, { m: "EH", sel: "Away -1", p: P.pEH1A, t: "EH1A", w: 1 },
      { m: "CS", sel: "Home clean sheet", p: P.pHCS, t: "HCS", w: 1 }, { m: "CS", sel: "Away clean sheet", p: P.pACS, t: "ACS", w: 1 },
      { m: "CS", sel: "Home win to nil", p: P.pWTNH, t: "WTNH", w: 1 }, { m: "CS", sel: "Away win to nil", p: P.pWTNA, t: "WTNA", w: 1 },
      // stage-2 first-half markets: real half-time scores only, publish gated on a global half-time sample of 200+
      { m: "1H", sel: "1H Home", p: P1.p1H, t: "FH1X2", w: 1 }, { m: "1H", sel: "1H Draw", p: P1.p1D, t: "FH1X2", w: 1 }, { m: "1H", sel: "1H Away", p: P1.p1A, t: "FH1X2", w: 1 },
      { m: "1H", sel: "1H Over 0.5", p: P1.p1O05, t: "FHO05", w: 1 }, { m: "1H", sel: "1H Under 0.5", p: P1.p1U05, t: "FHU05", w: 1 },
      { m: "1H", sel: "1H Over 1.5", p: P1.p1O15, t: "FHO15", w: 1 }, { m: "1H", sel: "1H Under 1.5", p: P1.p1U15, t: "FHU15", w: 1 },
      { m: "1H", sel: "1H Home or draw", p: P1.p1DC1X, t: "FHDC1X", w: 1 }, { m: "1H", sel: "1H Home or away", p: P1.p1DC12, t: "FHDC12", w: 1 }, { m: "1H", sel: "1H Draw or away", p: P1.p1DCX2, t: "FHDCX2", w: 1 },
      { m: "1H", sel: "1H Home (no draw)", p: P1.p1DNBH, t: "FHDNBH", w: 1 }, { m: "1H", sel: "1H Away (no draw)", p: P1.p1DNBA, t: "FHDNBA", w: 1 },
      // stage-3 second-half + halves-combo markets: same halves model, gated on the same global half-time sample
      { m: "2H", sel: "2H Home", p: P2.p2H, t: "SH1X2", w: 1 }, { m: "2H", sel: "2H Draw", p: P2.p2D, t: "SH1X2", w: 1 }, { m: "2H", sel: "2H Away", p: P2.p2A, t: "SH1X2", w: 1 },
      { m: "2H", sel: "2H Home or draw", p: P2.p2DC1X, t: "SHDC1X", w: 1 }, { m: "2H", sel: "2H Home or away", p: P2.p2DC12, t: "SHDC12", w: 1 }, { m: "2H", sel: "2H Draw or away", p: P2.p2DCX2, t: "SHDCX2", w: 1 },
      { m: "2H", sel: "2H Over 0.5", p: P2.p2O05, t: "SHO05", w: 1 }, { m: "2H", sel: "2H Under 0.5", p: P2.p2U05, t: "SHU05", w: 1 },
      { m: "2H", sel: "2H Over 1.5", p: P2.p2O15, t: "SHO15", w: 1 }, { m: "2H", sel: "2H Under 1.5", p: P2.p2U15, t: "SHU15", w: 1 },
      { m: "2H", sel: "2H Over 2.5", p: P2.p2O25, t: "SHO25", w: 1 }, { m: "2H", sel: "2H Under 2.5", p: P2.p2U25, t: "SHU25", w: 1 },
      { m: "2H", sel: "2H Home over 0.5", p: P2.p2HTO05, t: "SHHTO05", w: 1 }, { m: "2H", sel: "2H Away over 0.5", p: P2.p2ATO05, t: "SHATO05", w: 1 },
      { m: "2H", sel: "2H Home (no draw)", p: P2.p2DNBH, t: "SHDNBH", w: 1 }, { m: "2H", sel: "2H Away (no draw)", p: P2.p2DNBA, t: "SHDNBA", w: 1 },
      { m: "HC", sel: "Home win either half", p: J.weh_h, t: "WEH", w: 1 }, { m: "HC", sel: "Away win either half", p: J.weh_a, t: "WEH", w: 1 },
      { m: "HC", sel: "Home win both halves", p: J.wbh_h, t: "WBH", w: 1 }, { m: "HC", sel: "Away win both halves", p: J.wbh_a, t: "WBH", w: 1 },
      { m: "HC", sel: "1st half most goals", p: J.hsh1, t: "HSH", w: 1 }, { m: "HC", sel: "2nd half most goals", p: J.hsh2, t: "HSH", w: 1 },
      { m: "HC", sel: "Home 1st half most goals", p: J.hhsh1, t: "HHS", w: 1 }, { m: "HC", sel: "Home 2nd half most goals", p: J.hhsh2, t: "HHS", w: 1 },
      { m: "HC", sel: "Away 1st half most goals", p: J.ahsh1, t: "AHS", w: 1 }, { m: "HC", sel: "Away 2nd half most goals", p: J.ahsh2, t: "AHS", w: 1 },
      { m: "1H", sel: "1H BTTS Yes", p: J.p1B, t: "FBTS", w: 1 }, { m: "2H", sel: "2H BTTS Yes", p: J.p2B, t: "SBTS", w: 1 },
      // stage-4 full-time combo markets from the same score matrix (alts only)
      { m: "XB", sel: "Home & BTTS Yes", p: P.pXBH, t: "XBTTS", w: 1 }, { m: "XB", sel: "Draw & BTTS Yes", p: P.pXBD, t: "XBTTS", w: 1 }, { m: "XB", sel: "Away & BTTS Yes", p: P.pXBA, t: "XBTTS", w: 1 },
      { m: "XB", sel: "Home & BTTS No", p: P.pXNH, t: "XNO", w: 1 }, { m: "XB", sel: "Draw & BTTS No", p: P.pXND, t: "XNO", w: 1 }, { m: "XB", sel: "Away & BTTS No", p: P.pXNA, t: "XNO", w: 1 },
      { m: "EG", sel: "Exactly 1 goal", p: P.pEG1, t: "EG", w: 1 }, { m: "EG", sel: "Exactly 2 goals", p: P.pEG2, t: "EG", w: 1 }, { m: "EG", sel: "Exactly 3 goals", p: P.pEG3, t: "EG", w: 1 },
      { m: "EG", sel: "Home exactly 1 goal", p: P.pHEG1, t: "HEG", w: 1 }, { m: "EG", sel: "Home exactly 2 goals", p: P.pHEG2, t: "HEG", w: 1 },
      { m: "EG", sel: "Away exactly 1 goal", p: P.pAEG1, t: "AEG", w: 1 }, { m: "EG", sel: "Away exactly 2 goals", p: P.pAEG2, t: "AEG", w: 1 },
      { m: "MG", sel: "Total goals 1-2", p: P.pMG12, t: "MG", w: 1 }, { m: "MG", sel: "Total goals 2-3", p: P.pMG23, t: "MG", w: 1 },
      { m: "MG", sel: "Total goals 3-4", p: P.pMG34, t: "MG", w: 1 }, { m: "MG", sel: "Total goals 4-5", p: P.pMG45, t: "MG", w: 1 },
      { m: "MG", sel: "Home goals 1-2", p: P.pHMG12, t: "HMG", w: 1 }, { m: "MG", sel: "Home goals 2-3", p: P.pHMG23, t: "HMG", w: 1 },
      { m: "MG", sel: "Away goals 1-2", p: P.pAMG12, t: "AMG", w: 1 }, { m: "MG", sel: "Away goals 2-3", p: P.pAMG23, t: "AMG", w: 1 }
      // BTTS withheld from publication for now (dry run: High tier 6 picks at 50%); it stays fully validated and graded
    ];
    let rejectedM = null;
    const minTeamN = Math.min(lp.thN, lp.taN);
    if (st.n < 8) rejectedM = { reason: "league_too_small", detail: st.n + " matches on file for this league (need 8+)" };
    else if (minTeamN < 3) rejectedM = { reason: "thin_team_history", detail: "a team has only " + minTeamN + " match(es) on file " + (lpSrc === "global" ? "across all competitions (need 3+)" : "in this league (need 3+)") };
    let best = null, alts = [];
    if (!rejectedM) {
      const tierFor = c => { const lv = (valByLeague[stKey] || {})[c.t]; return lv && lv.n >= 10 && lv.acc != null ? lv.acc : ((valOverall[c.t] && valOverall[c.t].acc) || null); };
      const vNFor = c => { const lv = (valByLeague[stKey] || {})[c.t]; return lv && lv.n >= 10 ? lv.n : ((valOverall[c.t] || {}).n || 0); };
      const res = isReserve(norm(nm[0])) || isReserve(norm(nm[1]));
      const newLeague = lp.thN < 5 || lp.taN < 5;
      // calibration weighting: pull a probability toward the market's own
      // validated hit rate, weighted by backtest sample size; never inflate
      // headline pick stays on the core markets exactly as before; the wider
      // stage-1 markets publish as qualifying alternates (alts) per fixture
      const mx = cands.map(c => { const tier = tierFor(c), vN = vNFor(c);
        const pAdj = (tier != null && tier < c.p && vN > 0) ? c.p + (tier - c.p) * (vN / (vN + 8)) : c.p;
        return Object.assign({}, c, { p_adj: pAdj, tier, vN }); });
      const htGate = ((valOverall["FH1X2"] || { n: 0 }).n) >= 200;
      const HTKEYS = { "FH1X2":1,"FHO05":1,"FHU05":1,"FHO15":1,"FHU15":1,"FHDC1X":1,"FHDC12":1,"FHDCX2":1,"FHDNBH":1,"FHDNBA":1,
        "SH1X2":1,"SHDC1X":1,"SHDC12":1,"SHDCX2":1,"SHO05":1,"SHU05":1,"SHO15":1,"SHU15":1,"SHO25":1,"SHU25":1,
        "SHHTO05":1,"SHATO05":1,"SHDNBH":1,"SHDNBA":1,"WEH":1,"WBH":1,"HSH":1,"HHS":1,"AHS":1,"FBTS":1,"SBTS":1 };
      const ok = mx.filter(c => !c.w && c.p_adj >= THRESH[c.t]).sort((x, y) => y.p_adj - x.p_adj);
      alts = mx.filter(c => c.p_adj >= THRESH[c.t] && (!HTKEYS[c.t] || htGate)).sort((x, y) => y.p_adj - x.p_adj).slice(0, 12);
      const labelFor = c => {
        const thin = minTeamN < 3 || c.vN < 8;
        if (!thin && !newLeague && !res && !stale && c.p_adj >= 0.65 && c.tier >= 0.62) return "High";
        if (c.p_adj >= 0.58 && c.tier >= 0.50) return "Medium";
        return "Low";
      };
      alts.forEach(c => { c.label = labelFor(c); });
      if (ok.length) {
        const c = ok[0];
        const tier = c.tier, vN = c.vN;
        const label = labelFor(c);
        best = { market: c.m, sel: c.sel, p: +c.p.toFixed(4), p_adj: +c.p_adj.toFixed(4), confidence: { label, tier: tier == null ? null : +tier.toFixed(3), validated_n: vN } };
        const od = dailyOdds[fid], oddKey = SEL2ODD[norm(c.sel)];
        if (od && oddKey && od[oddKey] > 1) { best.odd = od[oddKey]; best.ev = +((c.p_adj * od[oddKey]) - 1).toFixed(3); }
        withPick++;
      }
    }
    picks[fid] = { id: fid, nm, lg: r.lg, kd, ln: meta.ln || "", cn: meta.cn || "", ko: meta.ko || kd, model: { lh: +lp.lh.toFixed(3), la: +lp.la.toFixed(3) }, baseline: { avg_goals: +lp.avgGoals.toFixed(2), avg_home: +lp.avgHome.toFixed(2), avg_away: +lp.avgAway.toFixed(2), n: st.n }, team_flags: { new_league_h: lp.thN < 5, new_league_a: lp.taN < 5 },
      probs: probs4, best, rejected: rejectedM,
      alts: alts.map(c => ({ m: c.m, sel: c.sel, p: +c.p.toFixed(4), p_adj: +c.p_adj.toFixed(4), t: c.t, label: c.label, tier: c.tier == null ? null : +c.tier.toFixed(3), vN: c.vN })),
      reserve: { h: isReserve(norm(nm[0])), a: isReserve(norm(nm[1])) },
      sample: { lg_matches: st.n, home_n: lp.thN, away_n: lp.taN } };
  }
  const valOut = { generated: new Date().toISOString(), store_days: storeDays, store_last: storeLast,
    method: "chronological walk-forward: each match graded with ratings fitted only on earlier matches of its league; leagues need 5+ prior matches; draw no bet graded on non-draws only (a draw refunds the stake); first-half and second-half markets and halves combos graded only on stored matches with real half-time scores (second-half goals = full-time minus half-time), first-half goal share fitted walk-forward per league; exact-goal, multigoal and 1X2/BTTS combo markets graded from the same score matrix on every graded match",
    overall: valOverall, calibration: Object.fromEntries(Object.entries(valOverall).map(([k, v]) => [k, v.cal || {}])), per_league_n: leagueCount, identity: { slugs_split: Object.keys(keptTeam).sort(), branches: branchCount, matches_excluded: identityExcluded },
    leagues_with_validation: Object.keys(valByLeague).length };
  fs.writeFileSync("data/universal-preds.json", JSON.stringify({ generated: new Date().toISOString(), date: all.date,
    model: "universal-dixon-coles-v1 (rho=-0.05, shrinkage K=3, K=6 under 3 matches, K=8 reserve teams, per-league fit; shared league names are split per country branch; picks publish only when both teams have 3+ matches on file in the league)",
    markets: ["1X2", "DC 1X/12/X2", "Over/Under 0.5-4.5", "Team totals home/away 0.5/1.5", "BTTS Yes/No", "Odd/Even", "Draw no bet", "European handicap -1/-2", "Clean sheet", "Win to nil", "First half 1X2/DC/over-under 0.5-1.5/DNB", "Second half 1X2/DC/over-under 0.5-2.5/DNB/team totals", "Halves combos (win either/both halves, highest scoring half, BTTS per half)", "1X2 & BTTS combos", "Exact goals", "Multigoals"],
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
  console.log(`first-half: 1X2 n ${o["FH1X2"] ? o["FH1X2"].n : 0} acc ${o["FH1X2"] ? o["FH1X2"].acc : "n/a"} brier ${o["FH1X2"] ? o["FH1X2"].brier : "n/a"} | O05 ${o["FHO05"] && o["FHO05"].n ? o["FHO05"].acc + "/" + o["FHO05"].brier : "n/a"} | U15 ${o["FHU15"] && o["FHU15"].n ? o["FHU15"].acc + "/" + o["FHU15"].brier : "n/a"} | DC1X ${o["FHDC1X"] && o["FHDC1X"].n ? o["FHDC1X"].acc + "/" + o["FHDC1X"].brier : "n/a"}`);
  console.log(`halves-2: SH1X2 n ${o["SH1X2"] ? o["SH1X2"].n : 0} acc ${o["SH1X2"] && o["SH1X2"].acc != null ? o["SH1X2"].acc : "n/a"} | SHO05 ${o["SHO05"] && o["SHO05"].n ? o["SHO05"].acc + "/" + o["SHO05"].brier : "n/a"} | WEH ${o["WEH"] && o["WEH"].n ? o["WEH"].acc : "n/a"} | HSH ${o["HSH"] && o["HSH"].n ? o["HSH"].acc : "n/a"} | SBTS ${o["SBTS"] && o["SBTS"].n ? o["SBTS"].acc : "n/a"}`);
  console.log(`combos: XBTTS n ${o["XBTTS"] ? o["XBTTS"].n : 0} acc ${o["XBTTS"] && o["XBTTS"].acc != null ? o["XBTTS"].acc : "n/a"} | EG2 ${o["EG"] && o["EG"].n ? o["EG"].acc : "n/a"} | MG23 ${o["MG"] && o["MG"].n ? o["MG"].acc : "n/a"} | HEG1 ${o["HEG"] && o["HEG"].n ? o["HEG"].acc : "n/a"}`);
  console.log(`validation: 1X2 acc ${o["1X2"].acc} brier ${o["1X2"].brier} ll ${o["1X2"].ll} | O2.5 ${o["O2.5"].acc}/${o["O2.5"].brier}/${o["O2.5"].ll} | BTTS ${o["BTTS"].acc}/${o["BTTS"].brier}/${o["BTTS"].ll} | DC1X ${o["DC1X"].acc}/${o["DC1X"].brier}/${o["DC1X"].ll}`);
})();
