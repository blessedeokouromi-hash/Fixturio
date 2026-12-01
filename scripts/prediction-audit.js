#!/usr/bin/env node
// Audits published pick probabilities against settled outcomes.
// This is an evaluation tool, not a way to promise or optimize betting returns.
const fs = require("fs");

function load(path, fallback) {
  try { return JSON.parse(fs.readFileSync(path, "utf8")); }
  catch (error) { return fallback; }
}

const history = load("history.json", { days: [] });
const days = Array.isArray(history.days) ? history.days : [];
const settled = [];
for (const day of days) {
  for (const pick of (Array.isArray(day.picks) ? day.picks : [])) {
    const p = Number(pick.probability);
    if (!Number.isFinite(p) || p < 0 || p > 100) continue;
    if (pick.result !== "won" && pick.result !== "lost") continue;
    settled.push({ p: p / 100, won: pick.result === "won", day: day.date });
  }
}

const bins = [
  { name: "0-49%", lo: 0, hi: 0.5 },
  { name: "50-59%", lo: 0.5, hi: 0.6 },
  { name: "60-69%", lo: 0.6, hi: 0.7 },
  { name: "70-79%", lo: 0.7, hi: 0.8 },
  { name: "80-89%", lo: 0.8, hi: 0.9 },
  { name: "90-100%", lo: 0.9, hi: 1.01 }
];

console.log("Fixturio published-pick calibration audit");
console.log("Settled picks: " + settled.length + " across " + days.length + " tracked days");
console.log("Band       n    stated   observed   Brier");
let totalBrier = 0;
for (const bin of bins) {
  const rows = settled.filter(x => x.p >= bin.lo && x.p < bin.hi);
  if (!rows.length) {
    console.log(bin.name.padEnd(10) + " 0    —        —          —");
    continue;
  }
  const observed = rows.filter(x => x.won).length / rows.length;
  const stated = rows.reduce((sum, x) => sum + x.p, 0) / rows.length;
  const brier = rows.reduce((sum, x) => sum + Math.pow(x.p - (x.won ? 1 : 0), 2), 0) / rows.length;
  totalBrier += brier * rows.length;
  const sampleWarning = rows.length < 30 ? " (small sample)" : "";
  console.log(bin.name.padEnd(10) + String(rows.length).padStart(4) +
    "  " + (stated * 100).toFixed(1).padStart(5) + "%   " +
    (observed * 100).toFixed(1).padStart(5) + "%    " + brier.toFixed(4) + sampleWarning);
}
if (settled.length) {
  console.log("Overall Brier score (lower is better): " + (totalBrier / settled.length).toFixed(4));
} else {
  console.log("No settled picks found; no calibration conclusion is possible.");
}
console.log("\nThis retrospective sample does not establish future performance or profitability.");
console.log("Do not use these estimates as a reason to stake money you cannot afford to lose.");
