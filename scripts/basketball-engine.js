// Basketball prediction engine. Reads the stored results database and
// today's priced picks file, runs the model in scripts/bb-model.js (a
// walk-forward ensemble of a margin model and margin-of-victory ELO, all
// computed locally with zero API calls), writes:
//   data/basketball-engine.json       (live file the page reads)
//   data/basketball-engine-<date>.json (immutable daily archive, graded
//                                       the next morning by basketball-grade.js)
// Every confidence label and validation number carries its sample size and
// period. Nothing is presented as guaranteed.
const fs = require("fs");
const model = require("./bb-model.js");
const RESULTS = process.env.RESULTS_FILE || "data/basketball-results.json";
const PICKS = process.env.PICKS_FILE || "data/basketball.json";
const QUARTERS = process.env.QUARTERS_FILE || "data/basketball-quarters.json";
const OUT = process.env.ENGINE_FILE || "data/basketball-engine.json";
const today = new Date().toISOString().slice(0, 10);

let store = null, picks = null, quarters = null;
try { store = JSON.parse(fs.readFileSync(RESULTS, "utf8")); } catch (e) {}
try { picks = JSON.parse(fs.readFileSync(PICKS, "utf8")); } catch (e) {}
try { quarters = JSON.parse(fs.readFileSync(QUARTERS, "utf8")); } catch (e) {}
if (!store || !picks) { console.log("Basketball engine: missing results or picks file; skipped."); process.exit(0); }

const out = model.run(store, picks, quarters);
fs.writeFileSync(OUT, JSON.stringify(out));
try { fs.writeFileSync("data/basketball-engine-" + today + ".json", JSON.stringify(out)); } catch (e) {}
const v = out.validation;
console.log("basketball engine: stored " + out.counts.stored_prior + " prior-season + " + out.counts.stored_cur + " current results, rows priced " + out.counts.priced_rows + ", qualified " + out.qualified + ", rejected " + JSON.stringify(out.rejected) + ", markets " + Object.values(out.games).reduce((s, e) => s + (e.markets || []).length, 0));
if (v) console.log("engine validation (walk-forward, " + v.n + " games " + v.from + " to " + v.to + "): ensemble acc " + v.acc + " (brier " + v.brier + "), margin model " + v.acc_margin + ", elo " + v.acc_elo + " | totals MAE " + (v.totals ? v.totals.mae + " pts on " + v.totals.n : "?") + " | team pts MAE " + (v.team_points ? v.team_points.mae : "?") + " | margin MAE " + (v.margin ? v.margin.mae : "?") + " | half MAE " + (v.half ? v.half.mae + " on " + v.half.n : "not yet measurable"));
