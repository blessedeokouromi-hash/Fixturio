// Central basketball API request budget. The provider's free plan allows
// 100 requests/day; every basketball script that touches the API records
// each request here (data/bb-api-usage.json) and is refused when its
// category ceiling or the daily cap is reached. Ceilings are adapted to the
// provider's real free-plan capabilities:
//   fixtures  3  (one /games?date call covers the whole day worldwide)
//   odds     40  (no odds?date on the free plan, so one per-fixture call)
//   results  15  (season/result top-ups; grading itself is local)
//   standings 0  (free plan only serves 2022-2024 seasons - not useful)
//   injuries  0  (no injury endpoint on the free plan)
//   emergency 10  (reserved for priority refreshes, admin-triggered)
// Unused budget stays available. The ledger is committed with the data so
// the admin dashboard can show what remains. Never silently exceeded.
const fs = require("fs");
const FILE = "data/bb-api-usage.json";
const CAP = 100;
const BUDGET = { fixtures: 3, odds: 40, results: 15, standings: 0, injuries: 0, emergency: 10 };
let led = null;
function load() {
  if (led) return led;
  try { led = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch (e) { led = null; }
  const d = new Date().toISOString().slice(0, 10);
  if (!led || led.date !== d) led = { date: d, total: 0, cap: CAP, budget: BUDGET, used: {}, log: [] };
  else { led.cap = CAP; led.budget = BUDGET; }
  return led;
}
function save() { try { fs.writeFileSync(FILE, JSON.stringify(load())); } catch (e) {} }
// charge(): returns true and records the request(s), or false when the
// category ceiling or the daily cap would be exceeded.
function charge(cat, n, script, endpoint) {
  const l = load(); n = Math.max(1, n | 0 || 1);
  if ((l.used[cat] || 0) + n > (l.budget[cat] || 0)) return false;
  if (l.total + n > CAP) return false;
  l.total += n; l.used[cat] = (l.used[cat] || 0) + n;
  l.log.push({ t: new Date().toISOString(), script: script || "unknown", cat: cat, endpoint: endpoint || "", calls: n });
  if (l.log.length > 400) l.log = l.log.slice(-400);
  save();
  return true;
}
function remaining() { return CAP - load().total; }
function status() {
  const l = load();
  return { date: l.date, total: l.total, cap: CAP, remaining: CAP - l.total, budget: l.budget, used: l.used, log: l.log.slice(-40) };
}
module.exports = { charge, remaining, status, CAP, BUDGET };
