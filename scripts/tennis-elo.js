// Tennis Elo prediction engine (stage 3). Ratings live in data/tennis-elo.json,
// seeded once from tour-level singles archives and refreshed by every daily
// build from that day's real results. Players are keyed surname|initial so the
// archive's "Carlos Alcaraz" and the live feed's "C. Alcaraz" share a rating.
// Predictions are probabilities from Elo only. A player with too little
// recorded history gets model "none" with the reason, never a made-up number.
// Surface ratings are seeded with matches; live rows carry no surface, so the
// daily refresh updates overall ratings only. The accuracy tracker logs every
// prediction once (data/tennis-predlog.json) and grades it against the real
// result when it lands: win/loss, or void for cancelled/retired matches and
// ones whose result never arrived within 7 days. Nothing here serves the site
// yet: predictions and the running accuracy record stay data-only for review.
const fs = require("fs");
// Tiers whose singles results fold into training and can earn predictions
// once both players carry 10+ rated matches. Ratings only ever come from
// stored real results, never invented.
const TIERS = { ATP: 1, WTA: 1, Challenger: 1, ITF: 1 };
const K0 = 250;
const kfac = (n) => K0 / Math.pow(n + 5, 0.4);
const winP = (a, b) => 1 / (1 + Math.pow(10, (b - a) / 400));

function pkey(name) {
  const t = String(name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const parts = t.split(/[\s.]+/).filter(Boolean);
  if (!parts.length) return null;
  return parts[parts.length - 1] + "|" + parts[0][0];
}

function parseCsv(text) {
  const rows = []; let row = [], field = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) { if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; } else field += c; }
    else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); field = ""; if (row.length > 1) rows.push(row); row = []; }
    else if (c !== "\r") field += c;
  }
  if (field !== "" || row.length > 1) { row.push(field); if (row.length > 1) rows.push(row); }
  const head = rows[0].map(s => s.trim());
  return rows.slice(1).map(r => { const o = {}; head.forEach((k, i) => o[k] = r[i] || ""); return o; });
}

function load(root) {
  const p = root + "/data/tennis-elo.json";
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch (e) { return null; }
}
function save(root, st) {
  st.updated = new Date().toISOString();
  fs.writeFileSync(root + "/data/tennis-elo.json", JSON.stringify(st));
}
function get(pool, k) { return pool[k] || [1500, 0]; }
function updateMatch(st, wk, lk, surface) {
  const [we, nw] = get(st.ratings, wk), [le, nl] = get(st.ratings, lk);
  const e = winP(we, le);
  st.ratings[wk] = [we + kfac(nw) * (1 - e), nw + 1];
  st.ratings[lk] = [le - kfac(nl) * (1 - e), nl + 1];
  if (surface) {
    const a = wk + "|" + surface, b = lk + "|" + surface;
    const [ws, ns] = get(st.ratings, a), [ls, ns2] = get(st.ratings, b);
    const es = winP(ws, ls);
    st.ratings[a] = [ws + kfac(ns) * (1 - es), ns + 1];
    st.ratings[b] = [ls - kfac(ns2) * (1 - es), ns2 + 1];
  }
  st.matches_seen++;
}

function seed(root, cache) {
  const st = { v: 1, seed: "Tour-level singles archives 2019-2026 (internal seed, refreshed daily from build results)", trained_through: "", matches_seen: 0, ratings: {}, folded: {} };
  let count = 0;
  for (const tour of ["atp", "wta"]) {
    const all = [];
    for (let y = 2019; y <= 2026; y++) {
      const f = cache + "/" + tour + "/" + tour + "_matches_" + y + ".csv";
      if (!fs.existsSync(f)) continue;
      for (const r of parseCsv(fs.readFileSync(f, "utf8"))) {
        if (!r.winner_name || !r.loser_name || !r.tourney_date) continue;
        all.push(r);
      }
    }
    all.sort((a, b) => Number(a.tourney_date) - Number(b.tourney_date) || Number(a.match_num || 0) - Number(b.match_num || 0));
    for (const r of all) {
      const wk = pkey(r.winner_name), lk = pkey(r.loser_name);
      if (!wk || !lk || wk === lk) continue;
      updateMatch(st, wk, lk, (r.surface || "").trim() || null);
      const d = r.tourney_date;
      if (d > (st.trained_through || "")) st.trained_through = d.slice(0, 4) + "-" + d.slice(4, 6) + "-" + d.slice(6, 8);
      count++;
    }
  }
  save(root, st);
  console.log("Elo seeded: " + count + " matches through " + st.trained_through + ", " + Object.keys(st.ratings).length + " rating entries.");
  return st;
}

// Winner from a live row: event_winner says First/Second Player, else sets.
function winnerOf(r) {
  if (r.winner === "First Player") return 1;
  if (r.winner === "Second Player") return 2;
  const s = String(r.sets || "").trim();
  const m = s.match(/^(\d+)\s*-\s*(\d+)$/);
  if (m && m[1] !== m[2]) return Number(m[1]) > Number(m[2]) ? 1 : 2;
  return 0;
}

function update(root, st) {
  const files = fs.readdirSync(root + "/data").filter(f => /^tn-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  let folded = 0, last = "";
  for (const f of files) {
    const d = f.slice(3, 13);
    if (d <= (st.trained_through || "")) continue; // seed already covers these dates
    let rows = [];
    try { rows = JSON.parse(fs.readFileSync(root + "/data/" + f, "utf8")); } catch (e) { continue; }
    if (!Array.isArray(rows)) rows = rows.m || [];
    for (const r of rows) {
      if (!r || !TIERS[r.tier]) continue;
      if (r.type !== "Singles" || r.status !== "Finished") continue;
      const id = String(r.id);
      if (st.folded[id]) continue;
      const w = winnerOf(r);
      if (!w) continue;
      const wk = pkey(w === 1 ? r.p1 : r.p2), lk = pkey(w === 1 ? r.p2 : r.p1);
      if (!wk || !lk || wk === lk) continue;
      updateMatch(st, wk, lk, null);
      st.folded[id] = d;
      folded++; if (d > last) last = d;
    }
  }
  if (last > (st.trained_through || "")) st.trained_through = last;
  save(root, st);
  return { folded, last };
}

function loadLog(root) {
  try { return JSON.parse(fs.readFileSync(root + "/data/tennis-predlog.json", "utf8")); }
  catch (e) { return { generated: new Date().toISOString(), preds: {} }; }
}
function saveLog(root, log) {
  log.updated = new Date().toISOString();
  const g = Object.values(log.preds).filter(p => p.status === "graded");
  const v = Object.values(log.preds).filter(p => p.status === "void").length;
  const bands = {};
  g.forEach(p => {
    const fav = Math.max(p.p1win, 1 - p.p1win);
    const b = fav < 0.6 ? "50-60%" : fav < 0.7 ? "60-70%" : fav < 0.8 ? "70-80%" : fav < 0.9 ? "80-90%" : "90%+";
    const t = bands[b] || (bands[b] = { n: 0, correct: 0 });
    t.n++; if (p.correct) t.correct++;
  });
  const correct = g.filter(p => p.correct).length;
  log.stats = { graded: g.length, correct, void: v,
    acc: g.length ? Math.round(1000 * correct / g.length) / 1000 : null, bands };
  fs.writeFileSync(root + "/data/tennis-predlog.json", JSON.stringify(log));
}

// Grade every still-open prediction against the result files on disk.
function grade(root, log) {
  const byId = {};
  const scan = (rows) => (Array.isArray(rows) ? rows : (rows && rows.m) || []).forEach(r => { if (r && r.id != null) byId[String(r.id)] = r; });
  try { scan(JSON.parse(fs.readFileSync(root + "/data/tennis.json", "utf8"))); } catch (e) {} // today's board first
  fs.readdirSync(root + "/data").filter(f => /^tn-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().forEach(f => {
    try { scan(JSON.parse(fs.readFileSync(root + "/data/" + f, "utf8"))); } catch (e) {} // result files win, newest last
  });
  let graded = 0, voided = 0;
  const now = Date.now();
  for (const id of Object.keys(log.preds)) {
    const p = log.preds[id];
    if (p.status !== "open") continue;
    const row = byId[id];
    if (!row) {
      if (now - Date.parse(p.logged + "T12:00:00Z") > 7 * 86400000) { p.status = "void"; p.why = "no result captured within 7 days"; voided++; }
      continue;
    }
    const stz = String(row.status || "");
    if (/cancel|postpon|abandon|walkover|walk over/i.test(stz)) { p.status = "void"; p.why = "match " + stz.toLowerCase(); voided++; continue; }
    if (stz !== "Finished") continue; // still pending or in progress
    const w = winnerOf(row);
    if (!w) { p.status = "void"; p.why = "finished but winner not determinable"; voided++; continue; }
    p.winner = w;
    p.correct = (w === 1) === (p.p1win >= 0.5);
    p.status = "graded"; p.graded_at = new Date().toISOString();
    graded++;
  }
  return { graded, voided };
}

function predict(root, st, log) {
  let today = {};
  try { today = JSON.parse(fs.readFileSync(root + "/data/tennis.json", "utf8")); } catch (e) { return null; }
  const preds = [], skipped = [];
  const todayIso = new Date().toISOString().slice(0, 10);
  for (const r of (today.m || [])) {
    if (!TIERS[r.tier]) continue;
    if (r.type !== "Singles" || r.status === "Finished") continue;
    const k1 = pkey(r.p1), k2 = pkey(r.p2);
    const [r1, n1] = k1 ? get(st.ratings, k1) : [1500, 0];
    const [r2, n2] = k2 ? get(st.ratings, k2) : [1500, 0];
    if (n1 < 10 || n2 < 10) { skipped.push({ id: r.id, p1: r.p1, p2: r.p2, reason: "insufficient rating history" }); continue; }
    const prob = Math.round(winP(r1, r2) * 1000) / 1000;
    preds.push({ id: r.id, p1: r.p1, p2: r.p2, tour: r.tour, round: r.round, date: r.date, time: r.time, p1win: prob, n1, n2 });
    // Log once at first sighting; the logged probability is frozen as the record.
    if (log && !log.preds[String(r.id)]) {
      log.preds[String(r.id)] = { p1: r.p1, p2: r.p2, tour: r.tour, round: r.round, date: r.date, time: r.time, p1win: prob, n1, n2, logged: todayIso, status: "open" };
    }
  }
  const out = { date: today.date || "", generated: new Date().toISOString(), model: "Elo, trained through " + (st.trained_through || "n/a") + " (" + st.matches_seen + " matches)", n: preds.length, skipped_n: skipped.length, m: preds, skipped: skipped.slice(0, 50), accuracy: log ? log.stats : undefined };
  fs.writeFileSync(root + "/data/tennis-predictions.json", JSON.stringify(out));
  return out;
}

function daily(root) {
  const st = load(root);
  if (!st) throw new Error("no ratings store; run: node scripts/tennis-elo.js seed <cacheDir>");
  const u = update(root, st);
  const log = loadLog(root);
  const gr = grade(root, log);
  const p = predict(root, st, log);
  saveLog(root, log);
  save(root, st);
  const acc = log.stats && log.stats.graded ? ("running accuracy " + (100 * log.stats.acc).toFixed(1) + "% on " + log.stats.graded + " graded") : "no graded predictions yet";
  console.log("Elo: folded " + u.folded + " new results (through " + st.trained_through + "); graded " + gr.graded + " predictions; predicted " + (p ? p.n : 0) + " matches, " + (p ? p.skipped_n : 0) + " without enough history; " + acc + ".");
  return p;
}

module.exports = { pkey, daily };

if (require.main === module) {
  const cmd = process.argv[2], arg = process.argv[3];
  try {
    if (cmd === "seed") seed(process.cwd(), arg || "/tmp/tnarch");
    else if (cmd === "daily") daily(arg || process.cwd());
    else console.log("usage: node tennis-elo.js seed <cacheDir> | daily <repoRoot>");
  } catch (e) { console.log("Elo step failed: " + String(e).slice(0, 200)); process.exit(1); }
}
