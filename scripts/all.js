const fs = require("fs");
// Provider: KickoffAPI (Hobby free plan, 100 req/day). History lives in
// teamdata.json in KickoffAPI ids, backfilled 2026-11-30 from 40 days of
// finished fixtures (7,119 matches). The Dixon-Coles model below is unchanged.
const KEY = process.env.KICKOFF_KEY;
const WINDOW = 45;        // days of stored results the model looks back on
const MIN_GAMES = 3;      // a team with fewer weighted games is flagged thin
const K_TEAM = 8;         // team shrinkage: about 8 games of evidence before a
                          // team's own record carries half the weight
const K_LEAGUE = 50;      // league scoring averages shrink toward the global
                          // average with this much counterweight
const K_FORM = 4;         // recent-form shrinkage: about 4 games before form
                          // carries its full weight
const W_FORM = 0.30;      // the most weight recent form can take from
                          // season-long strength (tuned in calibration)
const DECAY = 0.80;       // a result one day older weighs 80% of a fresher one
const RHO = 0;            // Dixon-Coles low-score correction (backtest: 0 beats -0.10 so far; refit when history deepens)
const THIN_GAMES = 6;     // combined sample below this marks a match thin
const VERYTHIN_GAMES = 3; // combined sample below this marks it very thin
const CUP_RE = /cup|copa|coppa|pokal|trophy|shield|super\s?cup|friendly|play-?offs?|qualif/i;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const hasErr = d => d.errors && Object.keys(d.errors).length > 0;
const iso = t => new Date(t).toISOString().slice(0, 10);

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
  return { response: d && d.data !== undefined ? d.data : d, meta: (d && d.meta) || null, errors: {} };
}

// KickoffAPI fixtures come back flat (id/date/status/league/home/away/score);
// lift them into the nesting the model reads (fixture/league/teams/score).
// History and today's fixtures join on normalized team and league names:
// KickoffAPI's ids are not stable across its merged sources (the same club
// appears under different tm_ ids on different dates), names are.
function normName(s) { let t = String(s || ""); try { t = t.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); } catch (e) {} return t.toLowerCase().replace(/[^a-z]/g, ""); }

const AL = (function () { try { return JSON.parse(fs.readFileSync("data/aliases.json", "utf8")); } catch (e) { return { lg: {}, tm: {} }; } })();
function keyOf(s, kind) {
  const n = normName(s);
  const map = kind === "lg" ? AL.lg : AL.tm;
  return map[n] || n;
}

function normalizeFixture(f) {
  return {
    fixture: { id: f.id, date: f.date, status: f.status },
    league: { id: f.league.id, name: f.league.name, season: f.league.season, country: f.league.country || "" },
    teams: { home: f.home, away: f.away },
    goals: { home: f.score.home, away: f.score.away },
    score: { fulltime: { home: f.score.home, away: f.score.away }, halftime: f.score.halftime }
  };
}

function load() {
  try {
    const d = JSON.parse(fs.readFileSync("teamdata.json", "utf8"));
    if (d && d.days) {
      Object.keys(d.days).forEach(k => {
        d.days[k] = d.days[k].map(r => [normName(r[0]), normName(r[1]), normName(r[2]), r[3], r[4], r[5] == null ? null : r[5], r[6] == null ? null : r[6]]);
      });
      return d;
    }
  } catch (e) {}
  return { days: {} };
}

function pois(l, k) {
  let p = Math.exp(-l);
  for (let i = 1; i <= k; i++) p *= l / i;
  return p;
}

// One Dixon-Coles score matrix per match. Every market (1X2, over/under 2.5,
// BTTS, correct score) is read off this single matrix, so the markets on a
// match can never disagree with each other.
function model(lh, la) {
  const cells = [];
  for (let i = 0; i <= 9; i++) {
    for (let j = 0; j <= 9; j++) {
      let p = pois(lh, i) * pois(la, j);
      if (i === 0 && j === 0) p *= 1 - lh * la * RHO;
      else if ((i === 0 && j === 1) || (i === 1 && j === 0)) p *= 1 + RHO;
      else if (i === 1 && j === 1) p *= 1 - RHO;
      if (p < 0) p = 0;
      cells.push({ i: i, j: j, p: p });
    }
  }
  const tot = cells.reduce((s, c) => s + c.p, 0);
  cells.forEach(c => { c.p /= tot; });
  let ph = 0, pd = 0, pa = 0, over = 0, btts = 0;
  cells.forEach(c => {
    if (c.i > c.j) ph += c.p; else if (c.i === c.j) pd += c.p; else pa += c.p;
    if (c.i + c.j >= 3) over += c.p;
    if (c.i > 0 && c.j > 0) btts += c.p;
  });
  const ranked = cells.slice().sort((a, b) => b.p - a.p);
  const top = ranked[0];
  return {
    s: top.i + "-" + top.j,
    st: ranked.slice(0, 3).map(c => c.i + "-" + c.j).join(", "),
    csP: Math.round(top.p * 100),
    csList: ranked.slice(0, 5).map(c => ({ s: c.i + "-" + c.j, p: Math.round(c.p * 1000) / 10 })),
    h: Math.round(ph * 100), d: Math.round(pd * 100), a: Math.round(pa * 100),
    o: Math.round(over * 100), b: Math.round(btts * 100)
  };
}

// First-half Poisson matrix: result and goal lines for the opening 45 minutes.
function model1(lh, la) {
  let ph = 0, pd = 0, pa = 0, o05 = 0, o15 = 0;
  for (let i = 0; i <= 6; i++) for (let j = 0; j <= 6; j++) {
    const p = pois(lh, i) * pois(la, j);
    if (i > j) ph += p; else if (i === j) pd += p; else pa += p;
    if (i + j >= 1) o05 += p;
    if (i + j >= 2) o15 += p;
  }
  const tot = ph + pd + pa || 1;
  return {
    h: Math.round(ph / tot * 100), d: Math.round(pd / tot * 100), a: Math.round(pa / tot * 100),
    o05: Math.round(o05 * 100), o15: Math.round(o15 * 100)
  };
}

(async () => {
  const now = Date.now();
  const today = iso(now);
  const yesterday = iso(now - 864e5);
  const db = load();

  // matches.js saves the day lists at the start of this build, so read those
  // files and only fall back to the API when one is missing or stale.
  // One day of fixtures, every page: /fixtures?date= returns 200 rows per page
// and KickoffAPI merges sources, so a single page can miss whole leagues and
// which leagues land on page 1 shifts between calls.
async function fetchDay(date) {
  const seen = new Set();
  const rows = [];
  let cursor = "";
  for (let page = 0; page < 10; page++) {
    const d = await api("/fixtures?date=" + date + (cursor ? "&cursor=" + cursor : ""));
    if (hasErr(d)) break;
    const list = d.response || [];
    for (const f of list) {
      if (f && f.id && !seen.has(f.id)) { seen.add(f.id); rows.push(f); }
    }
    const next = d.meta && d.meta.nextCursor;
    if (!next || !list.length) break;
    cursor = String(next);
  }
  return rows;
}

async function loadDay(off) {
    try {
      const f = JSON.parse(fs.readFileSync("data/d" + off + ".json", "utf8"));
      if (f.date === iso(now + off * 864e5)) return { response: f.response || [] };
    } catch (e) {}
    return { response: (await fetchDay(iso(now + off * 864e5))).map(normalizeFixture), errors: {} };
  }

  // Free plans can only reach the last day or two, so history grows one day per run.
  // Every day adds yesterday's finished matches, and the model gets sharper as it grows.
  // Yesterday is usually already stored (the backfill keeps it current), so
  // the history fetch is skipped unless the day is missing.
  const ry = db.days[yesterday] && db.days[yesterday].length ? { response: [] } : await loadDay(-1);
  if (hasErr(ry)) {
    console.log("Yesterday unavailable: " + JSON.stringify(ry.errors));
  } else {
    const rows = [];
    (ry.response || []).forEach(m => {
      if (["FT", "AET", "PEN"].indexOf(m.fixture.status.short) < 0) return;
      const ft = m.score && m.score.fulltime && m.score.fulltime.home !== null ? m.score.fulltime : m.goals;
      if (!ft || ft.home === null || ft.away === null) return;
      const ht = m.score && m.score.halftime && m.score.halftime.home != null && m.score.halftime.away != null ? m.score.halftime : null;
      rows.push([normName(m.league.name), normName(m.teams.home.name), normName(m.teams.away.name), ft.home, ft.away, ht ? ht.home : null, ht ? ht.away : null]);
    });
    if (rows.length) db.days[yesterday] = rows;
    console.log("Stored " + rows.length + " finished matches from " + yesterday);
  }
  Object.keys(db.days).forEach(d => { if (d < iso(now - WINDOW * 864e5)) delete db.days[d]; });
  fs.writeFileSync("teamdata.json", JSON.stringify(db));

  // Every stored result carries a recency weight.
  const all = [];
  Object.keys(db.days).forEach(d => {
    const ago = Math.round((now - new Date(d + "T00:00:00Z").getTime()) / 864e5);
    db.days[d].forEach(r => all.push([r[0], r[1], r[2], r[3], r[4], Math.pow(DECAY, Math.max(0, ago)), r[5] == null ? null : r[5], r[6] == null ? null : r[6]]));
  });
  console.log("Finished matches in history: " + all.length);

  // League scoring averages, home and away separate. A league with few games
  // shrinks toward the global average instead of switching to it wholesale,
  // so a 4-game league keeps a little of its own flavour without wild swings.
  const L = {};
  let gn = 0, ghg = 0, gag = 0;
  all.forEach(r => {
    const l = L[r[0]] || (L[r[0]] = { n: 0, h: 0, a: 0 });
    const w = r[5];
    l.n += w; l.h += w * r[3]; l.a += w * r[4];
    gn += w; ghg += w * r[3]; gag += w * r[4];
  });
  const G = { h: ghg / gn || 1.4, a: gag / gn || 1.1 };
  function lgAv(lid) {
    const l = L[lid];
    if (!l || l.n <= 0) return G;
    return {
      h: (l.h + G.h * K_LEAGUE) / (l.n + K_LEAGUE) || G.h,
      a: (l.a + G.a * K_LEAGUE) / (l.n + K_LEAGUE) || G.a
    };
  }

  // Per-team attack and defence, kept separate for home and away. Each is the
  // team's weighted goals scored or conceded in that venue, shrunk toward the
  // league average for that venue, expressed as a ratio (1 = average).
  const T = {};
  const mkT = () => ({ nh: 0, rh: 0, gh: 0, cgH: 0, na: 0, ra: 0, ga: 0, cgA: 0 });
  all.forEach(r => {
    const H = T[r[1]] || (T[r[1]] = mkT());
    const A = T[r[2]] || (T[r[2]] = mkT());
    H.nh += r[5]; H.rh += 1; H.gh += r[5] * r[3]; H.cgH += r[5] * r[4];
    A.na += r[5]; A.ra += 1; A.ga += r[5] * r[4]; A.cgA += r[5] * r[3];
  });
  const attH = (t, av) => t && t.nh > 0 ? (t.gh + K_TEAM * av.h) / (t.nh + K_TEAM) / av.h : 1;
  const defH = (t, av) => t && t.nh > 0 ? (t.cgH + K_TEAM * av.a) / (t.nh + K_TEAM) / av.a : 1;
  const attA = (t, av) => t && t.na > 0 ? (t.ga + K_TEAM * av.a) / (t.na + K_TEAM) / av.a : 1;
  const defA = (t, av) => t && t.na > 0 ? (t.cgA + K_TEAM * av.h) / (t.na + K_TEAM) / av.h : 1;

  // Recent form per team: last six matches, recency-weighted, venue-aware
  // (goals are compared to the average for the venue they were played at).
  const formOf = {};
  Object.keys(db.days).forEach(d => {
    const ago = Math.round((now - new Date(d + "T00:00:00Z").getTime()) / 864e5);
    db.days[d].forEach(r => {
      (formOf[r[1]] = formOf[r[1]] || []).push({ gf: r[3], ga: r[4], home: true, lg: r[0], ago: ago });
      (formOf[r[2]] = formOf[r[2]] || []).push({ gf: r[4], ga: r[3], home: false, lg: r[0], ago: ago });
    });
  });
  const last5 = id => (formOf[id] || [])
    .slice().sort((a, b) => a.ago - b.ago).slice(-5)
    .map(m => m.gf > m.ga ? "W" : m.gf === m.ga ? "D" : "L").join("");
  function formRatios(id) {
    const list = (formOf[id] || []).slice().sort((a, b) => a.ago - b.ago).slice(-6);
    if (!list.length) return null;
    let sw = 0, att = 0, def = 0;
    list.forEach(m => {
      const av = lgAv(m.lg);
      const w = Math.pow(DECAY, Math.max(0, m.ago));
      const gfN = m.home ? m.gf / av.h : m.gf / av.a;
      const gaN = m.home ? m.ga / av.a : m.ga / av.h;
      att += w * gfN; def += w * gaN; sw += w;
    });
    if (sw <= 0) return null;
    return {
      att: (att + K_FORM) / (sw + K_FORM),
      def: (def + K_FORM) / (sw + K_FORM),
      w: sw
    };
  }
  // Blend: season-long strength leads, recent form takes up to W_FORM of the
  // say, and less when the form sample is short.
  function blend(form, base, key) {
    if (!form) return base;
    const wF = W_FORM * Math.min(1, form.w / 6);
    return (1 - wF) * base + wF * form[key];
  }

  // Head to head from the stored results, most recent last.
  function h2hFor(hid, aid) {
    const rows = [];
    Object.keys(db.days).sort().forEach(d => db.days[d].forEach(r => {
      if ((r[1] === hid && r[2] === aid) || (r[1] === aid && r[2] === hid)) {
        rows.push({ d: d, sh: r[1] === hid ? r[3] : r[4], sa: r[1] === hid ? r[4] : r[3] });
      }
    }));
    if (!rows.length) return null;
    let hw = 0, dr = 0, aw = 0;
    rows.forEach(r => { if (r.sh > r.sa) hw++; else if (r.sh < r.sa) aw++; else dr++; });
    return { list: rows.slice(-5), hw, dr, aw };
  }

  // First-half scoring history per team, from stored half-time scores. A team
  // with no stored half-time data falls back to the league-typical share of
  // goals scored before the break, and the match is marked accordingly.
  const HT = {};
  const mkHT = () => ({ n: 0, hs: 0, hc: 0, fs: 0, fc: 0 });
  all.forEach(r => {
    if (r[6] == null || r[7] == null) return;
    const Hh = HT[r[1]] || (HT[r[1]] = mkHT());
    const Ah = HT[r[2]] || (HT[r[2]] = mkHT());
    const w = r[5];
    Hh.n += w; Hh.hs += w * r[6]; Hh.hc += w * r[7]; Hh.fs += w * r[3]; Hh.fc += w * r[4];
    Ah.n += w; Ah.hs += w * r[7]; Ah.hc += w * r[6]; Ah.fs += w * r[4]; Ah.fc += w * r[3];
  });
  const HT_SHARE = 0.45, K_HT = 8;
  function share1(id) {
    const t = HT[id];
    if (!t || t.n <= 0 || t.fs + t.fc <= 0) return { s: HT_SHARE, n: 0 };
    const s = (t.hs + t.hc + HT_SHARE * K_HT) / (t.fs + t.fc + K_HT);
    return { s: Math.min(0.65, Math.max(0.25, s)), n: +t.n.toFixed(2) };
  }

  function formWords(name, s) {
    if (!s || !s.length) return name + ": not enough recent results stored yet";
    const w = s.split("W").length - 1, d = s.split("D").length - 1, l = s.split("L").length - 1;
    const head = w >= 3 ? "in strong form" : w === 0 && l >= 3 ? "struggling" : "mixed form";
    return name + " " + head + " (" + w + "W " + d + "D " + l + "L in their last " + s.length + ")";
  }

  const tomorrow = iso(now + 864e5);
  const fx = await loadDay(0);
  if (hasErr(fx)) { console.error("Fixtures error: " + JSON.stringify(fx.errors)); process.exit(1); }
  console.log("Fixtures today: " + (fx.response || []).length);
  const fxt = await loadDay(1);
  const tomorrowList = hasErr(fxt) ? [] : (fxt.response || []);
  console.log("Fixtures tomorrow: " + tomorrowList.length);

  const out = {};
  const lg = {};
  let thin = 0;
  function predict(m) {
    if (["PST", "CANC", "ABD", "AWD", "WO"].indexOf(m.fixture.status.short) >= 0) return;
    const av = lgAv(keyOf(m.league.name, "lg"));
    const HK = keyOf(m.teams.home.name, "tm"), AK = keyOf(m.teams.away.name, "tm");
    const H = T[HK], A = T[AK];
    const fH = formRatios(HK), fA = formRatios(AK);
    const bAttH = blend(fH, attH(H, av), "att");
    const bDefA = blend(fA, defA(A, av), "def");
    const bAttA = blend(fA, attA(A, av), "att");
    const bDefH = blend(fH, defH(H, av), "def");
    let lh = av.h * bAttH * bDefA;
    let la = av.a * bAttA * bDefH;
    lh = Math.min(3.5, Math.max(0.2, lh));
    la = Math.min(3.5, Math.max(0.2, la));
    const mod = model(lh, la);
    mod.x = +lh.toFixed(2);
    mod.y = +la.toFixed(2);
    mod.form = { h: last5(HK), a: last5(AK) };
    mod.h2h = h2hFor(HK, AK);
    mod.why = formWords(m.teams.home.name, mod.form.h) + ". " + formWords(m.teams.away.name, mod.form.a) +
      ". The model expects about " + (lh + la).toFixed(1) + " goals.";
    // How much data stands behind this match: each side's weighted games.
    const nh = H ? H.rh + H.ra : 0, na = A ? A.ra + A.rh : 0;
    mod.n = { h: nh, a: na };
    const minN = Math.min(nh, na);
    mod.q = minN < VERYTHIN_GAMES ? "very-thin" : minN < THIN_GAMES ? "thin" : "ok";
    // First-half markets come from each side's stored half-time scoring
    // history. With none stored they are withheld rather than guessed.
    const sH = share1(HK), sA = share1(AK);
    if (sH.n <= 0 && sA.n <= 0) mod.fh = { q: "no" };
    else {
      mod.fh = model1(lh * sH.s, la * sA.s);
      mod.fh.x = +(lh * sH.s).toFixed(2);
      mod.fh.y = +(la * sA.s).toFixed(2);
      mod.fh.q = Math.min(sH.n, sA.n) < THIN_GAMES ? "thin" : "ok";
    }
    mod.cupish = CUP_RE.test(m.league.name || "");
    mod.lg = normName(m.league.name);
    mod.nm = [String(m.teams.home.name || ""), String(m.teams.away.name || "")];
    mod.kd = (m.fixture.date || "").slice(0, 10);
    if (minN < MIN_GAMES) thin++;
    out[m.fixture.id] = mod;
    lg[m.league.id] = 1;
  }
  fx.response.forEach(predict);
  tomorrowList.forEach(predict);
  console.log("Predicted " + Object.keys(out).length + " matches (" + thin + " on thin data)");
  if (!Object.keys(out).length) { console.error("No predictions built"); process.exit(1); }
  fs.writeFileSync("all.json", JSON.stringify({
    date: today, generated: new Date().toISOString(),
    leagues: Object.keys(lg).length, m: out
  }));
  // Slim snapshot of every prediction made today, for the next build to grade
  // against final scores (it reuses the results call, so no extra API use).
  const slim = {};
  Object.keys(out).forEach(id => {
    const m = out[id];
    slim[id] = { lg: m.lg, kd: m.kd, x: m.x, y: m.y, h: m.h, d: m.d, a: m.a, o: m.o, b: m.b, s: m.s, csP: m.csP, q: m.q, n: m.n };
  });
  try {
    fs.writeFileSync("data/preds.json", JSON.stringify({ date: today, generated: new Date().toISOString(), m: slim }));
    console.log("Saved preds snapshot: " + Object.keys(slim).length + " matches");
  } catch (e) { console.error("preds snapshot failed: " + e.message); }
})();
