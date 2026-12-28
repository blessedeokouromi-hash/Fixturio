// Basketball daily build. Same shape as football's daily.json, powered by
// api-basketball (v1.basketball.api-sports.io, free plan: 100 requests/day).
// Reads BASKETBALL_KEY from the environment; without it the build skips
// quietly so the schedule never shows a red X. Moneyline probabilities are
// odds-implied (overround removed) because basketball has no historical
// model here yet; nothing is presented as guaranteed.
// Writes data/basketball.json: { date, generated, picks[15], acca, m[] }
// API budget: every request is recorded in data/bb-api-usage.json by
// scripts/bb-budget.js and refused once the day's ceiling is reached
// (fixtures 3, odds 40, results 15, emergency 10 of the provider's 100/day;
// standings and injuries have no useful free-plan endpoint). A refused odds
// call never kills the build - the game just stays unpriced. Predictions
// come from scripts/bb-model.js on stored results (zero API calls).
// MOCK=1 runs on sample data.
const fs = require("fs");
const budget = require("./bb-budget.js");
const KEY = process.env.BASKETBALL_KEY;
const HOST = "https://v1.basketball.api-sports.io";
const OUT = process.env.MOCK === "1" ? "/tmp/basketball.json" : "data/basketball.json";
// Also keeps a per-day copy so the page can browse previous days (visitors pay zero API calls).
const dated = (o) => { const p = process.env.MOCK === "1" ? "/tmp/bb-" + o.date + ".json" : "data/bb-" + o.date + ".json"; try { fs.writeFileSync(p, JSON.stringify(o)); } catch (e) {} };
const today = new Date().toISOString().slice(0, 10);

// Major leagues by name so one games call covers the whole day worldwide.
const KEEP = /nba|wnba|ncaa|euroleague|eurocup|aba|acb|liga acb|serie a|lega|bbl|pro a|lnb|nbdl|gleague|kbl|cba|bsl|tbsl|bsk|lbl|nbl|big v|bcl|basketball champions/i;
const MIN_ODD = 1.05, ACCA_MAX_ODD = 2.2;

let nCalls = 0;
async function api(path, cat) {
  if (!KEY) { console.log("Basketball key missing; skipping the build."); process.exit(0); }
  nCalls++;
  const c = cat || "odds";
  if (process.env.MOCK !== "1" && !budget.charge(c, 1, "basketball.js", path)) {
    if (c === "odds") { console.log("basketball budget: " + c + " ceiling reached, skipping further pricing"); return []; }
    throw new Error("basketball budget: " + c + " ceiling reached");
  }
  await new Promise(r => setTimeout(r, 7500));
  const r = await fetch(HOST + path, { headers: { "x-apisports-key": KEY } });
  const d = await r.json();
  if (d.errors && Object.keys(d.errors).length) throw new Error("api error " + JSON.stringify(d.errors).slice(0, 200));
  return d.response || [];
}

function sample() {
  const L = (n, c) => ({ id: n.length * 7 + 3, name: n, country: { name: c } });
  const mk = (i, lh, ah, oh, oa, lg, co, t) => ({
    id: i, date: today + "T" + t, status: { short: "NS" },
    league: L(lg, co), country: { name: co },
    teams: { home: { name: lh }, away: { name: ah } },
    _odds: { Home: oh, Away: oa }
  });
  return [
    mk(1, "Boston Celtics", "Toronto Raptors", 1.18, 4.9, "NBA", "USA", "19:30"),
    mk(2, "Oklahoma City Thunder", "New Orleans Pelicans", 1.25, 3.95, "NBA", "USA", "20:00"),
    mk(3, "Denver Nuggets", "Utah Jazz", 1.22, 4.3, "NBA", "USA", "21:00"),
    mk(4, "Real Madrid", "Baskonia", 1.3, 3.5, "Liga ACB", "Spain", "19:00"),
    mk(5, "Barcelona", "Valencia", 1.42, 2.95, "Liga ACB", "Spain", "20:30"),
    mk(6, "Panathinaikos", "Maccabi Tel Aviv", 1.55, 2.5, "Euroleague", "Greece", "20:15"),
    mk(7, "Olympiacos", "Monaco", 1.48, 2.7, "Euroleague", "Greece", "19:45"),
    mk(8, "Fenerbahce", "Virtus Bologna", 1.36, 3.1, "Euroleague", "Turkey", "18:30"),
    mk(9, "Anadolu Efes", "Bayern Munich", 1.6, 2.4, "Euroleague", "Turkey", "17:30"),
    mk(10, "Lakers", "Warriors", 1.9, 1.95, "NBA", "USA", "03:30"),
    mk(11, "ASVEL", "Le Mans", 1.75, 2.1, "LNB Pro A", "France", "19:00"),
    mk(12, "London Lions", "Leicester Riders", 1.5, 2.6, "BBL", "UK", "19:30")
  ];
}

async function games() {
  if (process.env.MOCK === "1") return sample();
  return api("/games?date=" + today, "fixtures");
}

// Average moneyline odds across bookmakers for one game.
function moneyline(oddsRows) {
  const acc = { Home: [], Away: [] };
  // shape: response[] -> bookmakers[] -> bets[] -> values[]
  (oddsRows || []).forEach(r => (r.bookmakers || []).forEach(b => {
    const bets = b.bets || [];
    // try the two-way moneyline first, then the 3-way result's home/away legs
    const cands = bets.filter(bt => /^home\/away$/i.test((bt.name || "").trim()) || /3way result/i.test(bt.name || ""));
    for (const pick of cands) {
      let vh = null, va = null;
      (pick.values || []).forEach(v => {
        const s2 = String(v.value || "").trim().toLowerCase();
        const o = parseFloat(v.odd);
        if (!isFinite(o) || o < MIN_ODD) return;
        if (s2 === "home" || s2 === "1") vh = vh || o;
        if (s2 === "away" || s2 === "2") va = va || o;
      });
      if (vh && va) { acc.Home.push(vh); acc.Away.push(va); break; }
    }
  }));
  const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
  return { home: avg(acc.Home), away: avg(acc.Away) };
}

function implProb(oh, oa) {
  const ih = 1 / oh, ia = 1 / oa;
  return { home: ih / (ih + ia), away: ia / (ih + ia) };
}

// Game totals (Over/Under points) from the same odds response: pair Over/Under
// values that share a line, average across bookmakers, odds-implied probability
// with the overround removed. Skips team totals and period totals.
function totals(oddsRows) {
  const acc = {};
  (oddsRows || []).forEach(r => (r.bookmakers || []).forEach(b => {
    (b.bets || []).forEach(bt => {
      const name = String(bt.name || "").toLowerCase();
      if (!/total|over\/under/.test(name)) return;
      if (/home|away|first half|quarter|period|1st|2nd/.test(name)) return;
      const by = {};
      (bt.values || []).forEach(v => {
        const s2 = String(v.value || "").trim().toLowerCase();
        const o = parseFloat(v.odd);
        if (!isFinite(o) || o < 1.02) return;
        const isO = /^over/.test(s2), isU = /^under/.test(s2);
        if (!isO && !isU) return;
        const lm = /([\d.]+)/.exec(s2);
        const key = String(v.handicap != null ? v.handicap : (v.moreLess != null ? v.moreLess : (lm ? lm[1] : "")));
        by[key] = by[key] || {}; by[key][isO ? "o" : "u"] = o;
      });
      Object.keys(by).forEach(k => {
        const line = parseFloat(k);
        if (!isFinite(line)) return;
        const e = by[k];
        if (!e.o || !e.u) return;
        (acc[line] = acc[line] || []).push([e.o, e.u]);
      });
    });
  }));
  const lines = Object.keys(acc).map(Number);
  if (!lines.length) return null;
  // The line with the most bookmakers wins; tie-break toward a typical game total.
  lines.sort((a, b) => acc[b].length - acc[a].length || Math.abs(a - 160) - Math.abs(b - 160));
  const all = lines.map(k => {
    const ps = acc[k];
    let so = 0, su = 0; ps.forEach(pp => { so += 1 / pp[0]; su += 1 / pp[1]; });
    const oo = ps.length / so, ou = ps.length / su;
    const io = 1 / oo, iu = 1 / ou;
    return { line: k, oddO: Math.round(oo * 100) / 100, oddU: Math.round(ou * 100) / 100, pO: Math.round(io / (io + iu) * 100), pU: Math.round(iu / (io + iu) * 100) };
  });
  const line = lines[0];
  const best = all.find(e2 => e2.line === line);
  return Object.assign({ all }, best);
}


// --- Extra-market capture helpers (used for the odds history, not displayed) ---
const qrow = (g) => {
  const sc = g.scores;
  if (!sc || !sc.home || !sc.away) return null;
  const q = (t) => [t.quarter_1, t.quarter_2, t.quarter_3, t.quarter_4].map((x) => (x == null ? null : x));
  const qh = q(sc.home), qa = q(sc.away);
  if (qh.every((x) => x == null) && qa.every((x) => x == null)) return null;
  return { h: qh, a: qa };
};
// Point handicap: group bookmakers by the exact home-side handicap they quote
// (sign conventions differ between books, so averaging across conventions
// would be noise); keep the most common convention, average its odds.
function capHandicap(oddsRows) {
  const acc = {};
  (oddsRows || []).forEach(r => (r.bookmakers || []).forEach(b => (b.bets || []).forEach(bt => {
    if (!/handicap/i.test(String(bt.name || ""))) return;
    if (/half|quarter|qtr|period/i.test(String(bt.name || ""))) return;
    let vh = null, va = null, line = null;
    (bt.values || []).forEach(v => {
      const s2 = String(v.value || "").trim().toLowerCase();
      const o = parseFloat(v.odd);
      if (!isFinite(o) || o < 1.02) return;
      const isH = s2 === "home" || s2 === "1" || /^home/.test(s2);
      const isA = s2 === "away" || s2 === "2" || /^away/.test(s2);
      if (isH) {
        vh = o;
        if (v.handicap != null) line = String(v.handicap);
        else { const m = /([+-]?\d+(?:\.\d+)?)/.exec(s2); if (m) line = m[1]; }
      }
      if (isA) { va = o; }
    });
    if (vh && va && line != null) {
      const ln = parseFloat(line);
      if (isFinite(ln)) (acc[ln] = acc[ln] || []).push([vh, va]);
    }
  })));
  const keys = Object.keys(acc).map(Number).filter((x) => isFinite(x));
  if (!keys.length) return null;
  keys.sort((a, b) => acc[b].length - acc[a].length);
  const k = keys[0], pairs = acc[k];
  const avg = (i) => pairs.reduce((sum, p) => sum + p[i], 0) / pairs.length;
  return { line: k, oh: Math.round(avg(0) * 100) / 100, oa: Math.round(avg(1) * 100) / 100, books: pairs.length };
}
// Team totals (Over/Under on one team's points): most-booked line per side.
function capOverUnder(oddsRows, nameTest, sideTest, otherTest) {
  const acc = {};
  (oddsRows || []).forEach(r => (r.bookmakers || []).forEach(b => (b.bets || []).forEach(bt => {
    const name = String(bt.name || "");
    if (!nameTest.test(name) || !sideTest.test(name) || otherTest.test(name)) return;
    if (/first half|1st half|quarter|period/i.test(name)) return;
    const by = {};
    (bt.values || []).forEach(v => {
      const s2 = String(v.value || "").trim().toLowerCase();
      const o = parseFloat(v.odd);
      if (!isFinite(o) || o < 1.02) return;
      const isO = /^over/.test(s2), isU = /^under/.test(s2);
      if (!isO && !isU) return;
      const lm = /([\d.]+)/.exec(s2);
      const key = String(v.handicap != null ? v.handicap : (lm ? lm[1] : ""));
      if (!key) return;
      by[key] = by[key] || {}; by[key][isO ? "o" : "u"] = o;
    });
    Object.keys(by).forEach(k => {
      const e = by[k];
      if (!e.o || !e.u) return;
      const lk = parseFloat(k);
      if (isFinite(lk)) (acc[lk] = acc[lk] || []).push([e.o, e.u]);
    });
  })));
  return capPair(acc);
}
// Period totals (first half / first quarter, both teams): most-booked line.
function capPeriod(oddsRows, periodTest) {
  const acc = {};
  (oddsRows || []).forEach(r => (r.bookmakers || []).forEach(b => (b.bets || []).forEach(bt => {
    const name = String(bt.name || "");
    if (!periodTest.test(name) || /home|away/i.test(name)) return;
    if (!/over|under|total/i.test(name)) return;
    const by = {};
    (bt.values || []).forEach(v => {
      const s2 = String(v.value || "").trim().toLowerCase();
      const o = parseFloat(v.odd);
      if (!isFinite(o) || o < 1.02) return;
      const isO = /^over/.test(s2), isU = /^under/.test(s2);
      if (!isO && !isU) return;
      const lm = /([\d.]+)/.exec(s2);
      const key = String(v.handicap != null ? v.handicap : (lm ? lm[1] : ""));
      if (!key) return;
      by[key] = by[key] || {}; by[key][isO ? "o" : "u"] = o;
    });
    Object.keys(by).forEach(k => {
      const e = by[k];
      if (!e.o || !e.u) return;
      const lk = parseFloat(k);
      if (isFinite(lk)) (acc[lk] = acc[lk] || []).push([e.o, e.u]);
    });
  })));
  return capPair(acc);
}
// Period result (winner of a quarter or half): averages each side across
// bookmakers for one named market. Draw legs are averaged too so the two
// decisive rows can carry honest three-way shares.
function cap3way(oddsRows, nameTest) {
  const acc = {};
  (oddsRows || []).forEach(r => (r.bookmakers || []).forEach(b => (b.bets || []).forEach(bt => {
    if (!nameTest.test(String(bt.name || ""))) return;
    (bt.values || []).forEach(v => {
      const s2 = String(v.value || "").trim().toLowerCase();
      const o = parseFloat(v.odd);
      if (!isFinite(o) || o < 1.02) return;
      const side = s2 === "home" || s2 === "1" ? "h" : (s2 === "away" || s2 === "2" ? "a" : (s2 === "draw" || s2 === "x" ? "d" : null));
      if (!side) return;
      (acc[side] = acc[side] || []).push(o);
    });
  })));
  const avg = k => acc[k] && acc[k].length ? acc[k].reduce((sum, x) => sum + x, 0) / acc[k].length : null;
  const h = avg("h"), a = avg("a"), d = avg("d");
  return h && a ? { h: h, a: a, d: d } : null;
}
function capPair(acc) {
  const keys = Object.keys(acc).map(Number).filter((x) => isFinite(x));
  if (!keys.length) return null;
  keys.sort((a, b) => acc[b].length - acc[a].length || Math.abs(a - 90) - Math.abs(b - 90));
  const k = keys[0], pairs = acc[k];
  const avg = (i) => pairs.reduce((sum, p) => sum + p[i], 0) / pairs.length;
  return { line: k, oo: Math.round(avg(0) * 100) / 100, ou: Math.round(avg(1) * 100) / 100, books: pairs.length };
}

(async () => {
  if (!KEY) { console.log("Basketball key missing; skipping the build."); process.exit(0); }
  // Refresh mode: when today's data is already built, one games call patches
  // statuses, scores and team logos instead of rebuilding (a rebuild would
  // drop finished games and re-roll the picks and acca). Triggered by
  // dispatching the Basketball picks workflow in the evening.
  if (process.env.MOCK !== "1" && process.env.REBUILD !== "1") {
    try {
      const cur = JSON.parse(fs.readFileSync(OUT, "utf8"));
      if (cur.date === today) {
        if (!budget.charge("fixtures", 1, "basketball.js", "refresh /games")) throw new Error("basketball budget: fixtures ceiling reached");
        const r = await fetch(HOST + "/games?date=" + today, { headers: { "x-apisports-key": KEY } });
        const d = await r.json();
        if (d.errors && Object.keys(d.errors).length) throw new Error("api error " + JSON.stringify(d.errors).slice(0, 200));
        const byId = {}; (d.response || []).forEach(g => { byId[g.id] = g; });
        let patched = 0;
        (cur.m || []).forEach(row => {
          const g = byId[row.game_id];
          if (!g) return;
          patched++;
          if (g.status && g.status.short) row.status = g.status.short;
          if (g.scores) {
            if (g.scores.home && g.scores.home.total != null) row.sc_h = g.scores.home.total;
            if (g.scores.away && g.scores.away.total != null) row.sc_a = g.scores.away.total;
          }
          if (g.teams && g.teams.home && g.teams.home.logo) row.lh = row.lh || g.teams.home.logo;
          if (g.teams && g.teams.away && g.teams.away.logo) row.la = row.la || g.teams.away.logo;
        });
        cur.generated = new Date().toISOString();
        fs.writeFileSync(OUT, JSON.stringify(cur));
        dated(cur);
        console.log("basketball refresh: patched " + patched + "/" + (cur.m || []).length + " rows with 1 api call");
        return;
      }
    } catch (e) {
      if (!(e && e.code === "ENOENT")) throw e;
    }
  }
  const gs = await games();
  console.log("basketball debug: games returned " + gs.length);
  const kept = gs.filter(g => g && g.teams && g.teams.home && g.teams.away && KEEP.test(g.league && g.league.name || ""));
  console.log("basketball debug: kept after league filter " + kept.length);
  // Stale-status guard: some games come through with a not-started status even
  // though their tip-off time already passed, which used to let finished games
  // into the picks and the acca. Skip anything whose start is clearly in the past.
  const cutoff = Date.now() - 90 * 60 * 1000;
  let staleSkipped = 0;
  const open = kept.filter(g => !g.status || g.status.short === "NS").filter(g => {
    const t = Date.parse(g.date || "");
    if (t && !isNaN(t) && t < cutoff) { staleSkipped++; return false; }
    return true;
  }).slice(0, 120);
  if (staleSkipped) console.log("basketball debug: skipped " + staleSkipped + " games whose start already passed");
  console.log("basketball debug: upcoming to price " + open.length);

  // The free plan has no odds?date support (verified), so every game is
  // priced with one per-game odds call (cap 40 calls).
  const priced = [];
  const extras = [];
  const xm = [];
  const betCounts = {};
  for (const g of open) {
    let ml = null, tl = null, rows = null;
    if (process.env.MOCK === "1") ml = { home: g._odds.Home, away: g._odds.Away };
    else {
      try {
        rows = await api("/odds?game=" + g.id);
        (rows || []).forEach(r => (r.bookmakers || []).forEach(b => (b.bets || []).forEach(bt => { betCounts[bt.name] = (betCounts[bt.name] || 0) + 1; })));
        ml = moneyline(rows);
        tl = totals(rows);
        if (!ml || !ml.home || !ml.away) console.log("basketball debug: no moneyline in odds for game " + g.id);
      } catch (e) { console.log("basketball debug: odds failed for game " + g.id + ": " + String(e.message).slice(0, 180)); ml = null; }
      if (!ml || !ml.home || !ml.away) continue;
    }
    // One game's odds payload must never kill the whole build: if the feed
    // carries a shape we didn't expect, log it (with the stack head) and skip
    // this game instead of failing the day. Nothing is invented for it.
    try {
      const p = implProb(ml.home, ml.away);
      const when = (g.date || "").slice(11, 16) || g.time || "";
      const tot = side => g.scores && g.scores[side] && g.scores[side].total != null ? g.scores[side].total : null;
      const base = {
        game_id: g.id, league: g.league.name, country: (g.country && g.country.name) || "",
        time: when, status: (g.status && g.status.short) || "", home: g.teams.home.name, away: g.teams.away.name,
        lh: g.teams.home.logo || "", la: g.teams.away.logo || "",
        sc_h: tot("home"), sc_a: tot("away"),
        qs: qrow(g)
      };
      priced.push(Object.assign({}, base, {
        market: "Home team to win", odd: Math.round(ml.home * 100) / 100,
        probability: Math.round(p.home * 100)
      }));
      priced.push(Object.assign({}, base, {
        market: "Away team to win", odd: Math.round(ml.away * 100) / 100,
        probability: Math.round(p.away * 100)
      }));
      if (tl) {
        priced.push(Object.assign({}, base, {
          market: "Over " + tl.line + " pts", odd: tl.oddO, probability: tl.pO
        }));
        priced.push(Object.assign({}, base, {
          market: "Under " + tl.line + " pts", odd: tl.oddU, probability: tl.pU
        }));
      }
      // Extra market captures from the same odds response (zero extra API
      // calls): recorded for the odds history and future validation. None of
      // these are shown as picks until they pass the validation gates.
      if (rows) {
        const hc = capHandicap(rows), tth = capOverUnder(rows, /total/i, /home/i, /away/i),
          tta = capOverUnder(rows, /total/i, /away/i, /home/i),
          fh = capPeriod(rows, /first\s+half|1st\s+half/i), fq = capPeriod(rows, /first\s+quarter|1st\s+quarter/i);
        if (hc || tth || tta || fh || fq) {
          extras.push({ game_id: g.id, league: g.league.name, country: (g.country && g.country.name) || "",
            home: g.teams.home.name, away: g.teams.away.name, time: when,
            hc: hc, tt: { h: tth, a: tta }, fh: fh, fq: fq });
        }
        // Every extra market the bookmakers price for this game goes out as a
        // real, odds-backed row in xm (shown on the page, never invented):
        // additional game-total lines, team totals, first-half/first-quarter
        // totals and handicaps when the feed carries them.
        const fair = (o1, o2) => { const i1 = 1 / o1, i2 = 1 / o2, s2 = i1 + i2; return Math.round(i1 / s2 * 100); };
        const xr = (market, odd, prob) => xm.push({
          h: g.teams.home.name, a: g.teams.away.name, market: market, odd: Math.round(odd * 100) / 100, probability: prob,
          league: g.league.name, country: (g.country && g.country.name) || "", time: when,
          status: (g.status && g.status.short) || "", game_id: g.id,
          lh: g.teams.home.logo || "", la: g.teams.away.logo || "", sc_h: tot("home"), sc_a: tot("away")
        });
        (tl && tl.all ? tl.all : []).filter(e2 => e2.line !== tl.line).forEach(e2 => {
          xr("Over " + e2.line + " pts", e2.oddO, e2.pO); xr("Under " + e2.line + " pts", e2.oddU, e2.pU);
        });
        if (tth) { const ph = fair(tth.oo, tth.ou); xr("Home over " + tth.line + " pts", tth.oo, ph); xr("Home under " + tth.line + " pts", tth.ou, 100 - ph); }
        if (tta) { const pa = fair(tta.oo, tta.ou); xr("Away over " + tta.line + " pts", tta.oo, pa); xr("Away under " + tta.line + " pts", tta.ou, 100 - pa); }
        if (fh) { const pf = fair(fh.oo, fh.ou); xr("1st half over " + fh.line + " pts", fh.oo, pf); xr("1st half under " + fh.line + " pts", fh.ou, 100 - pf); }
        if (fq) { const pq = fair(fq.oo, fq.ou); xr("1st quarter over " + fq.line + " pts", fq.oo, pq); xr("1st quarter under " + fq.line + " pts", fq.ou, 100 - pq); }
        if (hc) { const pc = fair(hc.oh, hc.oa); xr("Handicap " + hc.line + ": Home", hc.oh, pc); xr("Handicap " + hc.line + ": Away", hc.oa, 100 - pc); }
        // Period results from the same payload: quarter winners (3-way, draw
        // legs priced by the books but only the decisive rows shown) and the
        // 1st-half result (2-way; a tied half grades as a push).
        [["1", /3\s*way result -\s*1st qtr/i], ["2", /3\s*way result -\s*2nd qtr/i], ["3", /3\s*way result -\s*3rd qtr/i], ["4", /3\s*way result -\s*4th qtr/i]].forEach(pair => {
          const w = cap3way(rows, pair[1]);
          if (w && w.d) {
            const ih = 1 / w.h, id = 1 / w.d, ia = 1 / w.a, sum = ih + id + ia;
            const ph = Math.round(ih / sum * 100), pd = Math.round(id / sum * 100);
            xr("Q" + pair[0] + " result: Home", w.h, ph); xr("Q" + pair[0] + " result: Away", w.a, 100 - ph - pd);
          }
        });
        const hhalf = cap3way(rows, /home\/away -\s*1st half/i);
        if (hhalf && !hhalf.d) { const p = fair(hhalf.h, hhalf.a); xr("1st half result: Home", hhalf.h, p); xr("1st half result: Away", hhalf.a, 100 - p); }
        const sh = capPeriod(rows, /2nd\s+half/i);
        if (sh) { const ps = fair(sh.oo, sh.ou); xr("2nd half over " + sh.line + " pts", sh.oo, ps); xr("2nd half under " + sh.line + " pts", sh.ou, 100 - ps); }
      }
    } catch (e) {
      console.log("basketball debug: post-odds processing failed for game " + g.id + ": " + String(e && e.message) + (e && e.stack ? " | " + String(e.stack).split("\n").slice(1, 4).join(" | ") : ""));
    }
    }
  if (extras.length) console.log("basketball debug: captured extra markets for " + extras.length + " games");
  console.log("basketball debug: bet names the feed carried: " + JSON.stringify(Object.keys(betCounts).sort().map(k => k + " x" + betCounts[k])));

  priced.sort((a, b) => b.probability - a.probability);

  // One pick per game: priced holds both sides of every game, so keep only
  // the higher-probability side (the list is already sorted) and the Top 15
  // never shows the same game twice with opposite predictions.
  const seenG = {};
  const pricedOnce = priced.filter(p => (seenG[p.game_id] ? false : (seenG[p.game_id] = 1, true)));
  const picks = pricedOnce.slice(0, 15).map(p => ({
    match: p.home + " vs " + p.away, market: p.market, odd: p.odd,
    probability: p.probability, league: p.league, country: p.country, time: p.time, game_id: p.game_id
  }));

  // Acca built independently from every priced leg, never copied from the
  // Top 15. Strict pass first (max 2 legs per league, 4 per country); if the
  // product cannot reach 20, top up with the next safest legs; if it ever
  // overshoots 50, drop the longest-odds legs until it fits.
  function buildSlip(pool, capLeague, capCountry, minOdd, maxOdd, minProb) {
    const perLeague = {}, perCountry = {}, usedG = {};
    const legs = [];
    let total = 1;
    const atCap = p => (perLeague[p.league] || 0) >= capLeague || (perCountry[p.country] || 0) >= capCountry;
    for (const p of pool) {
      if (total >= 20) break;
      if (atCap(p)) continue;
      if (usedG[p.game_id]) continue;
      if (p.odd < minOdd || p.odd > maxOdd || p.probability < minProb) continue;
      if (total * p.odd > 50) continue; // too short, would overshoot
      legs.push(p); total *= p.odd; usedG[p.game_id] = 1;
      perLeague[p.league] = (perLeague[p.league] || 0) + 1;
      perCountry[p.country] = (perCountry[p.country] || 0) + 1;
    }
    return { legs, total, atCap };
  }
  function asAcca(legs, total) {
    return {
      total: Math.round(total * 100) / 100,
      joint: Math.round(legs.reduce((s, l) => s * l.probability / 100, 1) * 1000) / 10,
      legs: legs.map(l => ({ match: l.home + " vs " + l.away, market: l.market, odd: l.odd, probability: l.probability, league: l.league, country: l.country, time: l.time, game_id: l.game_id }))
    };
  }
  const allPool = pricedOnce;
  const first = buildSlip(allPool, 2, 4, 1.12, 2.6, 45);
  let legs = first.legs, total = first.total;
  if (total < 20) {
    // top-up: same safety order, league cap lifted
    const perLeague = {}, perCountry = {}, usedG = {};
    legs.forEach(l => { perLeague[l.league] = (perLeague[l.league] || 0) + 1; perCountry[l.country] = (perCountry[l.country] || 0) + 1; usedG[l.game_id] = 1; });
    for (const p of allPool) {
      if (total >= 20) break;
      if (legs.includes(p) || usedG[p.game_id]) continue;
      if ((perLeague[p.league] || 0) >= 3 || (perCountry[p.country] || 0) >= 5) continue;
      if (p.odd < 1.12 || p.odd > 2.6 || p.probability < 45) continue;
      if (total * p.odd > 50) continue;
      legs.push(p); total *= p.odd; usedG[p.game_id] = 1;
      perLeague[p.league] = (perLeague[p.league] || 0) + 1;
      perCountry[p.country] = (perCountry[p.country] || 0) + 1;
    }
  }
  while (total > 50 && legs.length > 4) { // overshoot: drop the longest shot
    const i = legs.reduce((best, l, j) => l.odd > legs[best].odd ? j : best, 0);
    total /= legs[i].odd; legs.splice(i, 1);
  }
  let acca = null;
  if (legs.length >= 3 && total >= 20) {
    acca = asAcca(legs, total);
  } else {
    const short = allPool.filter(p => p.odd >= 1.5 && p.odd <= 2.2 && p.probability >= 45).slice(0, 3);
    if (short.length) acca = asAcca(short, short.reduce((s, l) => s * l.odd, 1));
  }

  const out = {
    date: today, generated: new Date().toISOString(),
    picks, acca, x: extras, xm,
    m: priced.map(p => ({ h: p.home, a: p.away, market: p.market, odd: p.odd, probability: p.probability, league: p.league, country: p.country, time: p.time, status: p.status || "", game_id: p.game_id, lh: p.lh || "", la: p.la || "", sc_h: p.sc_h, sc_a: p.sc_a }))
  };
  fs.writeFileSync(OUT, JSON.stringify(out));
  dated(out);
  console.log("basketball: " + priced.length / 2 + " priced games, " + picks.length + " picks, acca " + (acca ? acca.total + " (" + acca.legs.length + " legs, " + acca.joint + "%)" : "none") + ", " + nCalls + " api calls");
})().catch(e => {
  const msg = e && e.message ? e.message : String(e);
  // Provider-side daily-quota suspensions ("Your account is suspended") are
  // not a bug in this build: skip quietly, keep yesterday's data, and let the
  // rest of the daily workflow (live alerts, pushes) continue.
  if (/suspended/i.test(msg)) {
    console.log("basketball skipped: API account suspended (" + msg.slice(0, 140) + "). Keeping yesterday's data; nothing fabricated.");
    process.exit(0);
  }
  console.error("Basketball build failed: " + msg + (e && e.stack ? " | " + String(e.stack).split("\n").slice(1, 4).join(" | ") : ""));
  process.exit(1);
});
