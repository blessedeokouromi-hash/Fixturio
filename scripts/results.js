const fs = require("fs");
const KEY = process.env.API_FOOTBALL_KEY;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function load(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return fallback; }
}

function grade(market, h, a) {
  if (market === "Home win") return h > a;
  if (market === "Away win") return a > h;
  if (market.indexOf("Double chance 1X") === 0) return h >= a;
  if (market.indexOf("Double chance X2") === 0) return a >= h;
  if (market.indexOf("Double chance 12") === 0) return h !== a;
  if (market === "Over 2.5 goals") return h + a > 2.5;
  if (market === "Under 2.5 goals") return h + a < 2.5;
  if (market === "Both teams to score") return h > 0 && a > 0;
  if (market === "Both teams not to score") return h === 0 || a === 0;
  if (market === "Home or draw") return h >= a;
  if (market === "Draw or away") return a >= h;
  if (market === "Home or away") return h !== a;
  if (market === "Draw") return h === a;
  if (market === "BTTS Yes") return h > 0 && a > 0;
  if (market === "BTTS No") return h === 0 || a === 0;
  const ovM = market.match(/^Over ([0-9.]+)( goals)?$/i), unM = market.match(/^Under ([0-9.]+)( goals)?$/i);
  if (ovM) return h + a > +ovM[1];
  if (unM) return h + a < +unM[1];
  if (market === "Home team over 0.5 goals") return h >= 1;
  if (market === "Home team over 1.5 goals") return h >= 2;
  if (market === "Home team under 1.5 goals") return h < 2;
  if (market === "Away team over 0.5 goals") return a >= 1;
  if (market === "Away team over 1.5 goals") return a >= 2;
  if (market === "Away team under 1.5 goals") return a < 2;
  if (market === "Handicap home -1.5") return h - a >= 2;
  if (market === "Handicap away -1.5") return a - h >= 2;
  return null;
}

(async () => {
  if (!fs.existsSync("history.json")) fs.writeFileSync("history.json", JSON.stringify({ days: [] }));
  const old = load("daily.json", null);
  const hist = load("history.json", { days: [] });
  if (!old || !old.picks || !old.picks.length || !old.date) { console.log("No previous picks to check"); return; }
  const today = new Date().toISOString().slice(0, 10);
  if (old.date >= today) { console.log("Previous picks are from today, nothing to check yet"); return; }
  if (hist.days.some(d => d.date === old.date)) { console.log("Already checked " + old.date); return; }

  // Results source, cheapest first: the build's own sweep saved yesterday's
  // full fixture list minutes earlier (data/archive/<date>.json), so grade
  // from that copy and spend an api-sports call only when no archive exists.
  // This keeps the public tracker updating even while the provider's free
  // account is throttled. Matches join by fixture id when the ids come from
  // the same provider, otherwise by normalised team names.
  let fx = null, resSrc = "";
  const arch = load("data/archive/" + old.date + ".json", null);
  if (arch && arch.date === old.date && arch.response && arch.response.length) {
    fx = arch; resSrc = "archive(" + (arch.src || "archive") + ")";
  }
  if (!fx && KEY) {
    const r = await fetch("https://v3.football.api-sports.io/fixtures?date=" + old.date,
      { headers: { "x-apisports-key": KEY } });
    fx = await r.json();
    await sleep(7000);
    if ((fx.errors && Object.keys(fx.errors).length) || !fx.response) {
      console.error("Could not load results: " + JSON.stringify(fx.errors));
      return;
    }
    resSrc = "apisports";
  }
  if (!fx || !fx.response) { console.error("No results source for " + old.date); return; }

  const normName = s => String(s || "").toLowerCase().replace(/[^a-z]/g, "");
  const byId = {};
  const byName = {};
  fx.response.forEach(m => {
    if (!m || !m.fixture || !m.teams) return;
    byId[m.fixture.id] = m;
    byName[normName(m.teams.home && m.teams.home.name) + "|" + normName(m.teams.away && m.teams.away.name)] = m;
  });
  console.log("Results source: " + resSrc);
  const FIN = ["FT", "AET", "PEN"];
  let won = 0, lost = 0, voided = 0;
  const picks = old.picks.map(p => {
    const parts = String(p.match || "").split(" vs ");
    const m = byId[p.fixture] ||
      (parts.length === 2 ? byName[normName(parts[0]) + "|" + normName(parts[1])] : null);
    let result = "void", score = null;
    if (m && FIN.indexOf(m.fixture.status.short) >= 0) {
      const ft = m.score && m.score.fulltime && m.score.fulltime.home !== null ? m.score.fulltime : m.goals;
      const ok = grade(p.market, ft.home, ft.away);
      if (ok !== null) { result = ok ? "won" : "lost"; score = ft.home + "-" + ft.away; }
    }
    if (result === "won") won++; else if (result === "lost") lost++; else voided++;
    return { match: p.match, market: p.market, probability: p.probability, result, score };
  });

  // ---- Extra-markets ledger: grade every displayed extra market (team
  // shots/corners/cards, half-based markets, 1 Up) against the same results
  // response, so no extra API calls are spent. Half-time comes from the
  // archive's score.halftime when the source stored it; without it the
  // half-based lines stay void rather than guessed. Stats lines join the
  // banked Highlightly match statistics by team names and stay void when the
  // finished match is not banked yet. A 1 Up is won when the team led at
  // half-time or full-time; a brief mid-half lead these records cannot see
  // stays ungraded, never counted a loss.
  const htScore = (m) => {
    const sc = m.score || {};
    if (sc.halftime && sc.halftime.home != null && sc.halftime.away != null) return [sc.halftime.home, sc.halftime.away];
    return null;
  };
  const ftScore2 = (m) => {
    const ft = (m.score && m.score.fulltime && m.score.fulltime.home !== null) ? m.score.fulltime : m.goals;
    return ft && ft.home != null && ft.away != null ? [ft.home, ft.away] : null;
  };
  const statBank = {};
  try {
    const sb = JSON.parse(fs.readFileSync("data/store-stats-hly.json", "utf8"));
    Object.values(sb.matches || {}).forEach((v) => {
      if (v && v.home && v.away && v.ht && v.at) statBank[normName(v.home) + "|" + normName(v.away)] = { ht: v.ht, at: v.at };
    });
  } catch (e) {}
  const sideOf = (tName, m) => {
    const t = normName(tName || "");
    if (t === normName(m.teams && m.teams.home && m.teams.home.name)) return "h";
    if (t === normName(m.teams && m.teams.away && m.teams.away.name)) return "a";
    return null;
  };
  const gradeExtra = (market, m, st) => {
    const ft = ftScore2(m), ht = htScore(m);
    let x;
    if ((x = market.match(/^(First|Second) half to score more goals$/i))) {
      if (!ht || !ft) return null;
      return x[1].toLowerCase() === "first" ? ht[0] > ht[1] : (ft[0] - ht[0]) > (ft[1] - ht[1]);
    }
    if (market.indexOf("Equal goals in both halves") === 0) {
      if (!ht || !ft) return null;
      return (ft[0] - ht[0]) === (ft[1] - ht[1]);
    }
    if ((x = market.match(/^(First|Second) half (over|under) ([0-9.]+) goals$/i))) {
      if (!ht || !ft) return null;
      const seg = x[1].toLowerCase() === "first" ? ht : [ft[0] - ht[0], ft[1] - ht[1]];
      const tot = seg[0] + seg[1], ln = parseFloat(x[3]);
      return x[2].toLowerCase() === "over" ? tot > ln : tot < ln;
    }
    if ((x = market.match(/^(.*) to win either half$/i))) {
      if (!ft) return null;
      const side = sideOf(x[1], m);
      if (!side) return null;
      const my = side === "h" ? ft[0] : ft[1], op = side === "h" ? ft[1] : ft[0];
      if (my > op) return true; // winning at full time means leading in the second half
      if (!ht) return null;
      const mh = side === "h" ? ht[0] : ht[1], oh = side === "h" ? ht[1] : ht[0];
      return mh > oh;
    }
    if ((x = market.match(/^(.*) to lead by 1\+ goal at any time \(1 Up\)$/i))) {
      if (!ft) return null;
      const side = sideOf(x[1], m);
      if (!side) return null;
      const my = side === "h" ? ft[0] : ft[1], op = side === "h" ? ft[1] : ft[0];
      if (my > op) return true; // won by any margin: a 1-goal lead existed
      if (!ht) return null;
      const mh = side === "h" ? ht[0] : ht[1], oh = side === "h" ? ht[1] : ht[0];
      return mh > oh ? true : null; // trailing at both checkpoints: unverifiable, not a loss
    }
    // stats lines: team shots / shots on target / corners / cards
    if (st) {
      const side = sideOf(market.split(" over ")[0].split(" under ")[0], m);
      if (!side) return null;
      const mine = side === "h" ? st.ht : st.at;
      if (!mine) return null;
      let key = null, val = null;
      if (market.indexOf("shots on target") >= 0) { key = "sot"; val = mine.sot; }
      else if (market.indexOf(" shots") >= 0) { key = "shots"; val = mine.shots; }
      else if (market.indexOf("corners") >= 0) { key = "corners"; val = mine.corners; }
      else if (market.indexOf("cards") >= 0) { key = "yellow"; val = mine.yellow; }
      if (key === null || val == null) return null;
      const ln = parseFloat((market.match(/(?:over|under) ([0-9.]+) /) || [])[1]);
      if (!Number.isFinite(ln)) return null;
      return market.indexOf(" over ") >= 0 ? val > ln : val < ln;
    }
    return null;
  };
  const extras = [];
  (old.matches || []).forEach((mm) => {
    const ex = (mm.markets || []).filter((k) => k && k.tag === "extra");
    if (!ex.length) return;
    const m = byName[normName(mm.home) + "|" + normName(mm.away)];
    if (!m || FIN.indexOf(m.fixture.status.short) < 0) return;
    let st = statBank[normName(mm.home) + "|" + normName(mm.away)] || null;
    if (!st) {
      const hN = normName(mm.home), aN = normName(mm.away);
      for (const k of Object.keys(statBank)) {
        const pr = k.split("|");
        if ((pr[0] === hN && pr[1] === aN) || (pr[0] === aN && pr[1] === hN)) { st = statBank[k]; break; }
        if (!st && ((pr[0].indexOf(hN) >= 0 || hN.indexOf(pr[0]) >= 0) && (pr[1].indexOf(aN) >= 0 || aN.indexOf(pr[1]) >= 0))) { st = statBank[k]; break; }
      }
    }
    ex.forEach((k) => {
      const ok = gradeExtra(k.market, m, st);
      const ft = ftScore2(m);
      extras.push({ match: mm.home + " vs " + mm.away, market: k.market, probability: k.prob, n: k.n || null, result: ok === null ? "void" : (ok ? "won" : "lost"), score: ft ? ft[0] + "-" + ft[1] : null });
    });
  });
  let exWon = 0, exLost = 0;
  extras.forEach((x) => { if (x.result === "won") exWon++; else if (x.result === "lost") exLost++; });
  if (extras.length) console.log("Extra markets graded: " + exWon + " won, " + exLost + " lost, " + (extras.length - exWon - exLost) + " void");

  hist.days.push({ date: old.date, won, lost, voided, picks, extras, exWon, exLost });
  hist.days = hist.days.slice(-60);
  fs.writeFileSync("history.json", JSON.stringify(hist));
  // Public performance tracker, computed here in the daily job and served as a
  // static file, so visitors read it without any extra API use.
  const now = Date.now();
  const iso = t => new Date(t).toISOString().slice(0, 10);
  const rate = days => {
    let w = 0, l = 0;
    days.forEach(d => { w += d.won; l += d.lost; });
    return { won: w, lost: l, rate: (w + l) ? Math.round(w * 100 / (w + l)) : null };
  };
  const exAgg = {};
  hist.days.forEach((d) => (d.extras || []).forEach((x) => {
    if (x.result === "void") return;
    const f =
      /half to score more goals|Equal goals in both halves/i.test(x.market) ? "Halves comparison" :
      /(First|Second) half (over|under)/i.test(x.market) ? "Half goals" :
      /to win either half/i.test(x.market) ? "Win either half" :
      /1 Up/i.test(x.market) ? "1 Up" :
      /shots on target/i.test(x.market) ? "Shots on target" :
      /shots/i.test(x.market) ? "Shots" :
      /corners/i.test(x.market) ? "Corners" :
      /cards/i.test(x.market) ? "Cards" : "Other";
    const o = exAgg[f] || (exAgg[f] = { won: 0, lost: 0 });
    o[x.result === "won" ? "won" : "lost"]++;
  }));
  const fams = Object.keys(exAgg).map((k) => ({ name: k, won: exAgg[k].won, lost: exAgg[k].lost, rate: exAgg[k].won + exAgg[k].lost ? Math.round(exAgg[k].won * 100 / (exAgg[k].won + exAgg[k].lost)) : null }));
  let exAllW = 0, exAllL = 0; fams.forEach((f) => { exAllW += f.won; exAllL += f.lost; });
  const extrasAgg = { won: exAllW, lost: exAllL, rate: exAllW + exAllL ? Math.round(exAllW * 100 / (exAllW + exAllL)) : null, families: fams };
  fs.writeFileSync("track.json", JSON.stringify({
    updated: new Date().toISOString(),
    extras: extrasAgg,
    d7: rate(hist.days.filter(d => d.date >= iso(now - 6 * 864e5))),
    d30: rate(hist.days.filter(d => d.date >= iso(now - 29 * 864e5))),
    days: hist.days.length,
    since: hist.days[0].date
  }));
  // Stage 4: grade the full model, not just the picks. The previous build
  // saved every prediction (data/preds.json); grade them against the same
  // results response already fetched above, so no extra API calls are spent.
  try {
    const preds = load("data/preds.json", null);
    if (preds && preds.date === old.date && preds.m) {
      const gr = load("grading.json", {});
      if (!gr.days) gr.days = [];
      if (!gr.sum) gr.sum = { n: 0, brier: 0, hit: 0, sc: 0, goals: [0, 0], mk: {} };
      const MK = [
        ["Home win", q => q.h / 100, (h, a) => h > a],
        ["Away win", q => q.a / 100, (h, a) => a > h],
        ["Draw", q => q.d / 100, (h, a) => h === a],
        ["Double chance 1X (home or draw)", q => (q.h + q.d) / 100, (h, a) => h >= a],
        ["Double chance X2 (away or draw)", q => (q.d + q.a) / 100, (h, a) => a >= h],
        ["Double chance 12", q => (q.h + q.a) / 100, (h, a) => h !== a],
        ["Over 2.5 goals", q => q.o / 100, (h, a) => h + a > 2.5],
        ["Under 2.5 goals", q => 1 - q.o / 100, (h, a) => h + a < 2.5],
        ["Both teams to score", q => q.b / 100, (h, a) => h > 0 && a > 0],
        ["Both teams not to score", q => 1 - q.b / 100, (h, a) => h === 0 || a === 0]
      ];
      let n = 0, B = 0, hits = 0, sc = 0, gPred = 0, gAct = 0;
      const mk = {};
      MK.forEach(x => { mk[x[0]] = { p: 0, w: 0, n: 0 }; });
      Object.keys(preds.m).forEach(fid => {
        const q = preds.m[fid];
        if (q.kd !== old.date) return;
        const m = byId[fid];
        if (!m || FIN.indexOf(m.fixture.status.short) < 0) return;
        const ft = m.score && m.score.fulltime && m.score.fulltime.home !== null ? m.score.fulltime : m.goals;
        if (!ft || ft.home === null || ft.away === null) return;
        const h = ft.home, a = ft.away;
        n++;
        const yh = h > a ? 1 : 0, yd = h === a ? 1 : 0, ya = a > h ? 1 : 0;
        const ph = q.h / 100, pd = q.d / 100, pa = q.a / 100;
        B += ((ph - yh) * (ph - yh) + (pd - yd) * (pd - yd) + (pa - ya) * (pa - ya)) / 3;
        const best = ph >= pd && ph >= pa ? "H" : (pd >= pa ? "D" : "A");
        if ((best === "H" && yh) || (best === "D" && yd) || (best === "A" && ya)) hits++;
        if (q.s === h + "-" + a) sc++;
        gPred += (q.x || 0) + (q.y || 0);
        gAct += h + a;
        MK.forEach(x => {
          const t = mk[x[0]];
          t.p += x[1](q);
          if (x[2](h, a)) t.w++;
          t.n++;
        });
      });
      if (n > 0) {
        // The day's acca, graded leg by leg from the same response.
        let acca = null;
        if (old.acca && old.acca.legs && old.acca.legs.length) {
          let ok = true, allWon = true, prod = 1;
          old.acca.legs.forEach(leg => {
            const m = byId[leg.fixture];
            if (!m || FIN.indexOf(m.fixture.status.short) < 0) { ok = false; return; }
            const ft = m.score && m.score.fulltime && m.score.fulltime.home !== null ? m.score.fulltime : m.goals;
            if (!ft || ft.home === null || ft.away === null) { ok = false; return; }
            const g = grade(leg.market, ft.home, ft.away);
            if (g === null) { ok = false; return; }
            prod *= (leg.probability || 1);
            if (!g) allWon = false;
          });
          if (ok) acca = { legs: old.acca.legs.length, prob: +prod.toFixed(3), result: allWon ? "won" : "lost" };
        }
        // The day's confidence slip, graded exactly like the acca: every leg
        // against the real final score, the slip wins only when every leg does.
        let conf = null;
        if (old.confAcca && old.confAcca.legs && old.confAcca.legs.length) {
          let cok = true, cAllWon = true, cProd = 1;
          old.confAcca.legs.forEach(leg => {
            const m = byId[leg.fixture];
            if (!m || FIN.indexOf(m.fixture.status.short) < 0) { cok = false; return; }
            const ft = m.score && m.score.fulltime && m.score.fulltime.home !== null ? m.score.fulltime : m.goals;
            if (!ft || ft.home === null || ft.away === null) { cok = false; return; }
            const g = grade(leg.market, ft.home, ft.away);
            if (g === null) { cok = false; return; }
            cProd *= (leg.probability || 1);
            if (!g) cAllWon = false;
          });
          if (cok) conf = { legs: old.confAcca.legs.length, odds: old.confAcca.total, prob: +cProd.toFixed(3), result: cAllWon ? "won" : "lost" };
        }
        gr.updated = new Date().toISOString();
        if (!gr.since) gr.since = old.date;
        gr.days.push({ date: old.date, n, brier: +(B / n * 100).toFixed(2), hit: +(hits / n * 100).toFixed(1), sc: +(sc / n * 100).toFixed(1), goals: [+(gPred / n).toFixed(2), +(gAct / n).toFixed(2)], acca, conf });
        gr.days = gr.days.slice(-60);
        const s = gr.sum;
        MK.forEach(x => {
          const t = s.mk[x[0]] || (s.mk[x[0]] = { p: 0, w: 0, n: 0 });
          t.p += mk[x[0]].p; t.w += mk[x[0]].w; t.n += mk[x[0]].n;
        });
        s.n += n; s.brier += B; s.hit += hits; s.sc += sc;
        s.goals[0] += gPred; s.goals[1] += gAct;
        // Running record for the confidence slip: slips settled, how many won,
        // and the average total odds the slip actually carried.
        if (!s.conf) s.conf = { n: 0, won: 0, odds: 0 };
        if (conf) { s.conf.n++; if (conf.result === "won") s.conf.won++; s.conf.odds += (conf.odds || 0); }
        fs.writeFileSync("grading.json", JSON.stringify(gr));
        // The public tracker gains the model's own record (new fields only).
        const track = load("track.json", {});
        const bt = s.mk["Both teams to score"];
        track.model = {
          updated: gr.updated, since: gr.since, days: gr.days.length, n: s.n,
          brier: +(s.brier / s.n * 100).toFixed(2),
          hit: +(s.hit / s.n * 100).toFixed(1),
          btts: { pred: +(bt.p / bt.n * 100).toFixed(1), real: +(bt.w / bt.n * 100).toFixed(1) },
          goals: [+(s.goals[0] / s.n).toFixed(2), +(s.goals[1] / s.n).toFixed(2)]
        };
        if (s.conf && s.conf.n > 0) {
          const confDays = gr.days.filter(d => d.conf);
          track.model.accaConf = {
            since: confDays.length ? confDays[0].date : gr.since,
            days: confDays.length, slips: s.conf.n, won: s.conf.won,
            hit: Math.round(s.conf.won * 1000 / s.conf.n) / 10,
            avgOdds: Math.round(s.conf.odds / s.conf.n * 100) / 100
          };
        }
        fs.writeFileSync("track.json", JSON.stringify(track));
        console.log("Graded model on " + n + " matches: brier " + (B / n * 100).toFixed(2) + ", favourite hit " + (hits / n * 100).toFixed(1) + "%");
      } else {
        console.log("No finished model matches for " + old.date);
      }
    } else {
      console.log("No preds snapshot for " + old.date + ", model grading skipped");
    }
  } catch (e) {
    console.error("Model grading skipped: " + e.message);
  }
  console.log("Checked " + old.date + ": " + won + " won, " + lost + " lost, " + voided + " void");

  // Stage 4: nightly self-recalibration sweep (offline, no API calls).
  try { await require("./recalibrate.js")(); }
  catch (e) { console.error("Recalibration skipped: " + (e && e.message)); }
})();
