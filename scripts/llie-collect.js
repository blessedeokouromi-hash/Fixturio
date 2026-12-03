// LLIE Stage 2: durable per-competition match history + running stats.
// Reads teamdata.json (rolling 43-day finished-results store) and maps each
// finished match into a Lower League Intelligence Engine competition when both
// clubs are in that competition's seed club list (data/llie-competitions.json).
// Writes data/llie-history.json (append-only, never trimmed - preserves days as
// teamdata rolls) and data/llie-stats.json (aggregates for the stage-3 model).
// Pure local: zero API calls, zero quota. Usage: node scripts/llie-collect.js [--dry]
const fs = require("fs");

const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

(async () => {
  const dry = process.argv.includes("--dry");
  const reg = JSON.parse(fs.readFileSync("data/llie-competitions.json", "utf8"));
  const comps = reg.competitions;
  const td = JSON.parse(fs.readFileSync("teamdata.json", "utf8"));

  const histPath = "data/llie-history.json";
  let hist = { days: {} };
  if (fs.existsSync(histPath)) {
    try { hist = JSON.parse(fs.readFileSync(histPath, "utf8")); } catch (e) { hist = { days: {} }; }
  }
  if (!hist.days) hist.days = {};

  // normalised seed sets per competition
  const cdefs = comps.map(c => ({
    id: c.id,
    slugs: new Set((c.kickoff_slugs || []).map(norm)),
    seeds: new Set((c.seed_clubs || []).map(norm)),
    raw: c
  }));

  let newDays = 0, newMatches = 0, ambiguous = 0, skippedNoScores = 0, seen = 0;
  const report = {};

  for (const date of Object.keys(td.days).sort()) {
    if (hist.days[date]) continue; // already recorded, never rewritten
    const perComp = {};
    for (const m of td.days[date]) {
      const [slug, home, away, hs, as] = m;
      seen++;
      if (hs == null || as == null) { skippedNoScores++; continue; }
      const h = norm(home), a = norm(away);
      const hits = cdefs.filter(c => c.slugs.has(norm(slug)) && c.seeds.has(h) && c.seeds.has(a));
      if (!hits.length) continue;
      let comp = hits[0];
      if (hits.length > 1) { ambiguous++; comp = hits[0]; } // registry order wins; counted honestly
      (perComp[comp.id] = perComp[comp.id] || []).push([home, away, hs, as]);
      newMatches++;
      report[comp.id] = (report[comp.id] || 0) + 1;
    }
    if (Object.keys(perComp).length) { hist.days[date] = perComp; newDays++; }
  }

  // running aggregates over the FULL history (not just today's slice)
  const stats = { generated: new Date().toISOString(), days_covered: Object.keys(hist.days).length, competitions: {} };
  for (const c of comps) {
    let matches = 0, goals = 0, hw = 0, dr = 0, btts = 0, hg = 0, ag = 0, first = null, last = null;
    for (const date of Object.keys(hist.days).sort()) {
      const arr = hist.days[date][c.id];
      if (!arr) continue;
      if (!first) first = date;
      last = date;
      for (const [, , hs, as] of arr) {
        matches++; goals += hs + as; hg += hs; ag += as;
        if (hs > as) hw++;
        else if (hs === as) dr++;
        if (hs > 0 && as > 0) btts++;
      }
    }
    if (matches) {
      stats.competitions[c.id] = {
        matches, avg_goals: +(goals / matches).toFixed(2),
        home_win_pct: +((100 * hw) / matches).toFixed(1),
        draw_pct: +((100 * dr) / matches).toFixed(1),
        btts_pct: +((100 * btts) / matches).toFixed(1),
        avg_home_goals: +(hg / matches).toFixed(2),
        avg_away_goals: +(ag / matches).toFixed(2),
        first, last
      };
    } else {
      stats.competitions[c.id] = { matches: 0 };
    }
  }

  console.log(`teamdata matches scanned: ${seen}, already in history: days ${Object.keys(hist.days).length - newDays}, new days: ${newDays}, new mapped matches: ${newMatches}`);
  console.log(`no-score skipped: ${skippedNoScores}, ambiguous (multi-comp hit): ${ambiguous}`);
  for (const c of comps) {
    const s = stats.competitions[c.id];
    console.log(`${c.id}: ${s.matches} matches` + (s.matches ? `, avg ${s.avg_goals}, hw ${s.home_win_pct}%, btts ${s.btts_pct}%, ${s.first}..${s.last}` : " (none mapped)"));
  }

  if (dry) return;
  hist.generated = new Date().toISOString();
  hist.source = "teamdata.json rolling store mapped into LLIE competitions by seed-club membership (data/llie-competitions.json); append-only, preserved beyond the rolling window";
  hist.mapping = "provisional: hand-classified seed lists pending provider-roster reconciliation";
  fs.writeFileSync(histPath, JSON.stringify(hist, null, 1));
  fs.writeFileSync("data/llie-stats.json", JSON.stringify(stats, null, 1));
  console.log("wrote data/llie-history.json and data/llie-stats.json");
})();
