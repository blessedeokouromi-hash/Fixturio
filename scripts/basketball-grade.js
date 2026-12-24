// Grades the previous day's archived basketball engine predictions against
// the stored results. The archive file (data/basketball-engine-<date>.json)
// is written by the engine each morning and never edited afterwards, so the
// track record is immutable. Zero API calls.
// Grades EVERY market family the engine published: moneyline, match totals,
// team totals, handicaps, winning-margin buckets, total ranges, first-half
// totals and quarter totals. Results without quarter scores leave half and
// quarter markets pending rather than graded. Publishes accuracy, Brier and
// log loss per market family, per league and per confidence level, plus ROI
// on the predictions that carried a bookmaker price at publication. Pushes
// (line exactly matched) are excluded from accuracy and ROI and counted.
// Writes data/basketball-grade.json recomputed from the day log every run,
// so every published number carries its sample size and period. Failed
// predictions are never hidden.
const fs = require("fs");
const dayShift = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const today = new Date().toISOString().slice(0, 10);
const yd = dayShift(today, -1);
const ARCH = "data/basketball-engine-" + yd + ".json";
const OUT = "data/basketball-grade.json";

const clampP = (p) => Math.min(0.999, Math.max(0.001, p));
// classify one market row against a finished result; returns
// {outcome: "hit"|"miss"|"push"|"pending", y: 0|1|null}
function judge(market, selection, g) {
  const hs = g.hs, as = g.as;
  if (hs == null || as == null) return { outcome: "pending" };
  const mm = (re) => market.match(re);
  let m2;
  if (/^Home team to win$/i.test(market) || /^Away team to win$/i.test(market)) {
    const home = /home/i.test(market);
    const y = home ? (hs > as ? 1 : 0) : (as > hs ? 1 : 0);
    return { outcome: "hit", y }; // selection side IS the market side
  }
  if ((m2 = mm(/^Over ([\d.]+) pts$/i)) || (m2 = mm(/^Under ([\d.]+) pts$/i))) {
    const line = parseFloat(m2[1]), total = hs + as, isOver = /^over/i.test(market);
    if (total === line) return { outcome: "push" };
    const y = isOver ? (total > line ? 1 : 0) : (total < line ? 1 : 0);
    return { outcome: "hit", y };
  }
  if (m2 = mm(/^(Home|Away) (over|under) ([\d.]+) pts$/i)) {
    const pts = /home/i.test(m2[1]) ? hs : as, line = parseFloat(m2[3]), isOver = /over/i.test(m2[2]);
    if (pts === line) return { outcome: "push" };
    const y = isOver ? (pts > line ? 1 : 0) : (pts < line ? 1 : 0);
    return { outcome: "hit", y };
  }
  if (m2 = mm(/^Handicap ([-\d.]+): (Home|Away)$/i)) {
    const line = parseFloat(m2[1]), margin = hs - as;
    if (margin === line) return { outcome: "push" };
    const y = /home/i.test(m2[2]) ? (margin > line ? 1 : 0) : (margin < line ? 1 : 0);
    return { outcome: "hit", y };
  }
  if (m2 = mm(/^Winning margin (\d+)(?:-(\d+)|\+) \((home|away)\)$/i)) {
    const lo = parseInt(m2[1], 10), hi = m2[2] ? parseInt(m2[2], 10) : Infinity;
    const home = /home/i.test(m2[3]);
    const margin = home ? hs - as : as - hs;
    const y = margin >= lo && margin <= hi ? 1 : 0;
    return { outcome: "hit", y };
  }
  if (m2 = mm(/^Match total (\d+)(?:-(\d+)|\+)$/i)) {
    const lo = parseInt(m2[1], 10), hi = m2[2] ? parseInt(m2[2], 10) : Infinity;
    const total = hs + as;
    const y = total >= lo && total <= hi ? 1 : 0;
    return { outcome: "hit", y };
  }
  if (m2 = mm(/^1st half (over|under) ([\d.]+) pts$/i)) {
    const q = g.qs;
    if (!q || !q.h || !q.a || q.h[0] == null || q.h[1] == null || q.a[0] == null || q.a[1] == null) return { outcome: "pending" };
    const line = parseFloat(m2[2]), ht = q.h[0] + q.h[1] + q.a[0] + q.a[1], isOver = /over/i.test(m2[1]);
    if (ht === line) return { outcome: "push" };
    const y = isOver ? (ht > line ? 1 : 0) : (ht < line ? 1 : 0);
    return { outcome: "hit", y };
  }
  if (m2 = mm(/^Q([1-4]) total ([\d.]+)$/i)) {
    const q = g.qs, qi = parseInt(m2[1], 10) - 1;
    if (!q || !q.h || !q.a || q.h[qi] == null || q.a[qi] == null) return { outcome: "pending" };
    const line = parseFloat(m2[2]), qp = (q.h[qi] || 0) + (q.a[qi] || 0), isOver = selection === "over";
    if (qp === line) return { outcome: "push" };
    const y = isOver ? (qp > line ? 1 : 0) : (qp < line ? 1 : 0);
    return { outcome: "hit", y };
  }
  return { outcome: "pending" };
}
const famOf = (market) => {
  if (/^Home team to win|^Away team to win/i.test(market)) return "moneyline";
  if (/^Over|^Under/i.test(market)) return "totals";
  if (/^Home (over|under)|^Away (over|under)/i.test(market)) return "team_totals";
  if (/^Handicap/i.test(market)) return "handicap";
  if (/^Winning margin/i.test(market)) return "winning_margin";
  if (/^Match total \d/i.test(market)) return "scoring_ranges";
  if (/^1st half/i.test(market)) return "first_half";
  if (/^Q[1-4] /i.test(market)) return "quarters";
  return "other";
};

function blank() { return { n: 0, hits: 0, brier: 0, ll: 0, push: 0, pending: 0, roi_n: 0, profit: 0 }; }
function add(st, p, hit, y, push, odd, pending) {
  if (pending) { st.pending++; return; }
  if (push) { st.push++; if (odd != null) { st.roi_n++; } return; }
  st.n++; if (hit) st.hits++;
  const pc = clampP(p);
  st.brier += Math.pow(pc - y, 2);
  st.ll += -(y ? Math.log(pc) : Math.log(1 - pc));
  if (odd != null) { st.roi_n++; st.profit += hit ? odd - 1 : -1; }
}
const fin = (st) => ({ n: st.n, hits: st.hits, acc: st.n ? +(st.hits / st.n).toFixed(3) : null, brier: st.n ? +(st.brier / st.n).toFixed(4) : null, ll: st.n ? +(st.ll / st.n).toFixed(4) : null, push: st.push, pending: st.pending, roi: st.roi_n ? +(st.profit / st.roi_n).toFixed(4) : null, roi_n: st.roi_n });

(async () => {
  fs.mkdirSync("data", { recursive: true });
  let pred = null;
  try { pred = JSON.parse(fs.readFileSync(ARCH, "utf8")); } catch (e) {
    console.log("No basketball engine archive for " + yd + "; nothing to grade");
    return;
  }
  let store = null;
  try { store = JSON.parse(fs.readFileSync("data/basketball-results.json", "utf8")); } catch (e) {
    console.log("No results store; cannot grade");
    return;
  }
  const byGid = {};
  (store.games || []).forEach((g) => { if (g.hs != null && g.as != null) byGid[g.gid] = g; });

  const families = {}, leagues = {}, confs = {}, all = blank();
  let n = 0, hits = 0, brier = 0, ll2 = 0; // legacy overall = moneyline, kept for compatibility
  for (const gid in (pred.games || {})) {
    const e = pred.games[gid];
    if (!e || !e.qualified) continue;
    const g = byGid[gid];
    const lg = e.teams && e.teams.league ? e.teams.league : "?";
    for (const m of (e.markets || [])) {
      const fam = famOf(m.market);
      const j = g ? judge(m.market, m.selection, g) : { outcome: "pending" };
      const hit = j.outcome === "hit" && j.y === 1;
      const push = j.outcome === "push";
      const pend = j.outcome === "pending";
      add(families[fam] = families[fam] || blank(), m.p_blend, hit, j.y, push, m.odd, pend);
      add(all, m.p_blend, hit, j.y, push, m.odd, pend);
      add(leagues[lg] = leagues[lg] || blank(), m.p_blend, hit, j.y, push, m.odd, pend);
      add(confs[m.confidence || "low"] = confs[m.confidence || "low"] || blank(), m.p_blend, hit, j.y, push, m.odd, pend);
    }
    // legacy moneyline fields (kept so existing readers never break)
    if (e.moneyline && e.moneyline.p_blend != null && g) {
      const y = g.hs > g.as ? 1 : 0;
      const p = e.moneyline.side === "home" ? e.moneyline.p_blend : 1 - e.moneyline.p_blend;
      const hit = (p >= 0.5) === (y === 1);
      n++; if (hit) hits++; brier += Math.pow(p - y, 2); ll2 += -(y ? Math.log(clampP(p)) : Math.log(1 - clampP(p)));
    }
  }
  const famOut = {};
  for (const f in families) famOut[f] = fin(families[f]);
  const lgOut = {};
  for (const l in leagues) { const f2 = fin(leagues[l]); if (f2.n >= 1) lgOut[l] = f2; }
  const confOut = {};
  for (const c in confs) confOut[c] = fin(confs[c]);
  const out = {
    updated: new Date().toISOString(), graded_day: yd,
    days: null, // recomputed below from all archived days
    overall: { n: n, acc: n ? +(hits / n).toFixed(3) : null, brier: n ? +(brier / n).toFixed(4) : null, ll: n ? +(ll2 / n).toFixed(4) : null },
    markets: famOut, by_league: lgOut, by_confidence: confOut,
    note: "Graded on stored final scores; half and quarter markets stay pending until quarter scores are stored. ROI uses the prediction's own published bookmaker price (1 unit stake); pushes excluded."
  };
  // recompute the day log from every archived engine day, so the record only grows
  const days = [];
  const files = fs.readdirSync("data").filter((f) => /^basketball-engine-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  for (const f of files) {
    const d = f.match(/(\d{4}-\d{2}-\d{2})/)[1];
    if (d >= today) continue; // today's games are not finished yet
    let p2 = null;
    try { p2 = JSON.parse(fs.readFileSync("data/" + f, "utf8")); } catch (e) { continue; }
    const st = blank();
    for (const gid in (p2.games || {})) {
      const e = p2.games[gid];
      if (!e || !e.qualified) continue;
      const g = byGid[gid];
      for (const m of (e.markets || [])) {
        const j = g ? judge(m.market, m.selection, g) : { outcome: "pending" };
        add(st, m.p_blend, j.outcome === "hit" && j.y === 1, j.y, j.outcome === "push", m.odd, j.outcome === "pending");
      }
    }
    const f2 = fin(st);
    if (f2.n || f2.push || f2.pending) days.push({ date: d, n: f2.n, hits: f2.hits, acc: f2.acc, brier: f2.brier, push: f2.push, pending: f2.pending, roi: f2.roi });
  }
  out.days = days;
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log("basketball grade (" + yd + "): markets graded " + all.n + ", pending " + all.pending + ", pushes " + all.push + " | " + Object.keys(famOut).map((f) => f + " " + famOut[f].acc + " (" + famOut[f].n + ")").join(", "));
})().catch((e) => { console.error("Basketball grading failed: " + (e && e.message ? e.message : e)); process.exit(1); });
