// Grades the previous day's archived basketball engine predictions against the
// stored results. The archive file (data/basketball-engine-<date>.json) is
// written by the engine itself each morning and never edited afterwards, so
// the track record is immutable. Zero API calls. Writes
// data/basketball-grade.json: { updated, days: [{date, n, hits, brier,
// leagues}], overall: {n, acc, brier} } recomputed from the day log every
// run, so every published number carries its sample size and period.
const fs = require("fs");
const dayShift = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const today = new Date().toISOString().slice(0, 10);
const yd = dayShift(today, -1);
const ARCH = "data/basketball-engine-" + yd + ".json";
const OUT = "data/basketball-grade.json";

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
  let n = 0, hits = 0, brier = 0;
  const leagues = {};
  for (const gid in (pred.games || {})) {
    const e = pred.games[gid];
    if (!e || !e.qualified || !e.moneyline || e.moneyline.p_blend == null) continue;
    const g = byGid[gid];
    if (!g) continue; // result not stored yet
    const y = g.hs > g.as ? 1 : 0;
    const p = e.moneyline.side === "home" ? e.moneyline.p_blend : 1 - e.moneyline.p_blend;
    const hit = (p >= 0.5) === (y === 1);
    n++; if (hit) hits++; brier += (p - y) * (p - y);
    const d = leagues[g.lg] || (leagues[g.lg] = { n: 0, hits: 0 });
    d.n++; if (hit) d.hits++;
  }
  let out = { updated: null, days: [], overall: null };
  try { out = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch (e) {}
  out.days = (out.days || []).filter((x) => x.date !== yd);
  out.days.push({ date: yd, n, hits, brier: +(brier || 0).toFixed(4), leagues });
  out.days.sort((a, b) => (a.date < b.date ? -1 : 1));
  let N = 0, H = 0, B = 0;
  out.days.forEach((x) => { N += x.n; H += x.hits; B += (x.brier || 0) * x.n; });
  out.overall = N ? { n: N, acc: +(H / N).toFixed(3), brier: +(B / N).toFixed(4), from: out.days[0].date, to: out.days[out.days.length - 1].date } : null;
  out.updated = new Date().toISOString();
  fs.writeFileSync(OUT, JSON.stringify(out));
  console.log("Basketball grade " + yd + ": " + n + " graded, " + hits + " hits" + (n ? " (" + Math.round(hits / n * 100) + "%)" : "") + "; record now " + N + " graded" + (N ? ", acc " + (H / N * 100).toFixed(1) + "%" : ""));
})().catch((e) => { console.error("Basketball grade failed: " + (e && e.message ? e.message : e)); process.exit(1); });
